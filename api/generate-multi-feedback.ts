/**
 * Multi-question take-home feedback endpoint (feedback_task, essay).
 *
 * The task carries a `questions` array (lib/feedback-questions.ts); the student
 * submits an `answers` array ([{ question_id, text }]). Each question gets its
 * own AI feedback, with depth scaling to the question's marks (a concise
 * validated plan for short answers and a fuller validated plan with linked
 * annotations for extended responses) — see
 * lib/multi-question-feedback.ts.
 *
 * Mirrors the single-question (generate-feedback) and maths (generate-maths-
 * feedback) endpoints: one rate-limit charge + one 3-draft cap per submission,
 * per-question skill reads aggregated into ONE recordSkillSignals call, the same
 * post-submission side-effects (profile stale, autosave clear, AGS passback).
 * Questions are independent (no cross-question "Hence" context in v1).
 */

import Anthropic from '@anthropic-ai/sdk';
import { getSupabase } from '../lib/auth.js';
import { withHandler } from '../lib/with-handler.js';
import { checkAndLogRateLimit } from '../lib/rate-limit.js';
import { captureError } from '../lib/sentry.js';
import { buildSystemPrompt } from '../prompts/feedback-system.js';
import { generateQuestionFeedback, aggregateSkillAssessments } from '../lib/multi-question-feedback.js';
import { isFeedbackQuestionsTask, type FeedbackQuestion } from '../lib/feedback-questions.js';
import { serializeExamAnswers } from '../lib/exam-transcript.js';
import { readSkillProfile, recordSkillSignals } from '../lib/skill-profile.js';
import { getDisciplineForCourse } from '../data/nesa-courses.js';
import { currentYearLevelFromGraduationYear } from '../data/nesa-reference.js';
import { postCompletionIfLinked } from '../lib/lti/ags.js';
import { buildFeedbackOutcomeContext } from '../lib/feedback-outcome-context.js';
import { compileFeedbackGuidance } from '../lib/feedback-guidance.js';
import {
  buildFeedbackTraceEnvelope,
  buildUnobservedTeacherTrace,
} from '../lib/feedback-trace.js';
import {
  buildTaskContextSnapshot,
  taskContextPublicMeta,
} from '../lib/task-context.js';
import { generateInsightsSignals } from '../lib/insights-signals-feedback.js';
import { resolveGuidanceIndependentSkillAssessment } from '../lib/guidance-independent-skills.js';

const MAX_DRAFTS = 3;
const MAX_TOTAL_CHARS = 50000; // summed across all answers — bounds cost

interface SubmittedAnswer { text: string; selected_option_id: string }

/** A submission is atomic from the student's perspective: every attempted
 * question must have accepted feedback before any draft is stored. A missing
 * result is treated as a failure as defensively as an explicit `ok: false`. */
export function failedAttemptedQuestionIds(
  results: Array<{ question_id: string; ok: boolean }>,
  attemptedQuestionIds: string[],
): string[] {
  const byId = new Map(results.map((result) => [result.question_id, result]));
  return attemptedQuestionIds.filter((id) => byId.get(id)?.ok !== true);
}

function normaliseAnswerText(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
}

/** Compare only student-authored answer content. Question snapshots and option
 * text can change shape over time, but must not make an unchanged draft look new. */
function answersMatchLatest(
  questions: FeedbackQuestion[],
  submitted: Map<string, SubmittedAnswer>,
  previous: unknown,
): boolean {
  if (!Array.isArray(previous)) return false;
  const prior = new Map<string, any>();
  for (const answer of previous) {
    if (answer && typeof answer.question_id === 'string') prior.set(answer.question_id, answer);
  }
  return questions.every((q) => {
    const next = submitted.get(q.id);
    const before = prior.get(q.id);
    return q.type === 'multiple_choice'
      ? (next?.selected_option_id || '') === (before?.selected_option_id || '')
      : normaliseAnswerText(next?.text) === normaliseAnswerText(before?.text);
  });
}

/** Map a client `answers` array to { question_id -> {text, selected_option_id} }.
 *  Text questions carry `text`; multiple-choice carry `selected_option_id`. */
function sanitiseAnswers(input: any): Map<string, SubmittedAnswer> {
  const out = new Map<string, SubmittedAnswer>();
  if (!Array.isArray(input)) return out;
  for (const a of input) {
    const qid = a && typeof a.question_id === 'string' ? a.question_id : '';
    if (!qid) continue;
    out.set(qid, {
      text: a && typeof a.text === 'string' ? a.text : '',
      selected_option_id: a && typeof a.selected_option_id === 'string' ? a.selected_option_id : '',
    });
  }
  return out;
}

/**
 * A non-empty MC selection must match an option stored on that question.
 * Validate the complete request before deterministic marking: otherwise a
 * forged id could enter the "attempted" branch and receive the hidden answer
 * key and teacher explanations despite not selecting a real option.
 */
export function invalidMcOptionQuestionIds(
  questions: FeedbackQuestion[],
  submitted: ReadonlyMap<string, { selected_option_id?: string | null }>,
): string[] {
  return questions
    .filter((q) => q.type === 'multiple_choice')
    .filter((q) => {
      const selectedId = submitted.get(q.id)?.selected_option_id || '';
      return !!selectedId && !(q.options || []).some((option) => option.id === selectedId);
    })
    .map((q) => q.id);
}

/** A multiple-choice question is objective — mark it deterministically (no LLM).
 * Attempted questions reveal the answer and option explanations for formative
 * use. Unanswered questions return a renderer-compatible empty result without
 * copying any answer-key or teacher-authored option feedback into the payload. */
export function markMcQuestion(q: FeedbackQuestion, a: SubmittedAnswer | undefined) {
  const opts = q.options || [];
  const selId = a?.selected_option_id || null;
  if (!selId) {
    return {
      question_id: q.id,
      type: 'multiple_choice' as const,
      marks: q.marks,
      ok: true,
      mc: {
        selected_option_id: null,
        selected_option_text: null,
        correct: false,
        unanswered: true,
      },
      skill_assessment: [] as any[],
    };
  }

  const selOpt = opts.find((o) => o.id === selId) || null;
  // Defence in depth: the endpoint rejects this before marking, but this helper
  // itself must never reveal a key or explanation for an invalid selection.
  if (!selOpt) {
    return {
      question_id: q.id,
      type: 'multiple_choice' as const,
      marks: q.marks,
      ok: false,
      mc: {
        selected_option_id: null,
        selected_option_text: null,
        correct: false,
        invalid_selection: true,
      },
      skill_assessment: [] as any[],
    };
  }
  const correctOpt = opts.find((o) => o.id === q.correct_option_id) || null;
  return {
    question_id: q.id,
    type: 'multiple_choice' as const,
    marks: q.marks,
    ok: true,
    mc: {
      selected_option_id: selOpt ? selOpt.id : null,
      selected_option_text: selOpt ? selOpt.text : null,
      correct_option_id: q.correct_option_id || null,
      correct_option_text: correctOpt ? correctOpt.text : null,
      selected_option_feedback: selOpt?.feedback || null,
      correct_option_feedback: correctOpt?.feedback || null,
      correct: !!selOpt && selOpt.id === q.correct_option_id,
    },
    skill_assessment: [] as any[],
  };
}

export default withHandler({ methods: ['POST'], label: 'generate-multi-feedback' }, async (req, res, ctx) => {
  const user = ctx.user!;
  const {
    task_id,
    answers,
    keystroke_count,
    paste_attempts_blocked,
    typing_session_count,
    total_typing_time_ms,
    time_to_first_keystroke_ms,
    student_attachments,
  } = req.body || {};

  if (!task_id) return res.status(400).json({ error: 'task_id is required.' });
  if (!Array.isArray(answers) || answers.length === 0) {
    return res.status(400).json({ error: 'Write at least one answer before getting feedback.' });
  }

  // Lock: graded or already-submitted-for-marking blocks further drafts.
  // .limit(1) matters: without it maybeSingle() errors when MORE than one row
  // matches (e.g. two graded drafts), which would silently unlock the task.
  // Any read error fails CLOSED.
  const supabase = getSupabase();
  const { data: locked, error: lockErr } = await supabase
    .from('submissions')
    .select('id, graded_at, submitted_for_marking')
    .eq('student_id', user.id)
    .eq('task_id', task_id)
    .or('graded_at.not.is.null,submitted_for_marking.eq.true')
    .limit(1)
    .maybeSingle();
  if (lockErr) {
    captureError(lockErr, { stage: 'lock-check-multi', task_id, user_id: user.id });
    return res.status(403).json({ error: 'Could not confirm this task is still open for drafts. Please try again in a moment.' });
  }
  if (locked) {
    const reason = locked.graded_at
      ? 'This task has been marked by your teacher. You cannot submit further drafts.'
      : 'You have already submitted this task for marking. AI feedback is disabled until your teacher marks it.';
    return res.status(403).json({ error: reason });
  }

  // Load task + verify it's a multi-question take-home assessment + membership.
  const { data: task } = await supabase.from('tasks').select('*').eq('id', task_id).maybeSingle();
  if (!task) return res.status(404).json({ error: 'Task not found.' });
  if (!task.published_at) return res.status(400).json({ error: 'This task is a draft and not yet open for submissions.' });
  if (!isFeedbackQuestionsTask(task)) {
    return res.status(400).json({ error: 'This task is not a multi-question take-home assessment.' });
  }
  const { data: membership } = await supabase
    .from('class_members')
    .select('student_id')
    .eq('class_id', task.class_id)
    .eq('student_id', user.id)
    .maybeSingle();
  if (!membership) return res.status(403).json({ error: 'You are not a member of this task\'s class.' });

  // Draft version + 3-draft cap. Fail closed on a read error — never skip the
  // cap and spend Anthropic calls blind.
  const { data: priorSubs, error: priorErr } = await supabase
    .from('submissions')
    .select('draft_version, answers, feedback, task_context')
    .eq('student_id', user.id)
    .eq('task_id', task_id)
    .order('draft_version', { ascending: true });
  if (priorErr) {
    captureError(priorErr, { stage: 'prior-drafts-read-multi', task_id, user_id: user.id });
    return res.status(500).json({ error: 'Could not check your draft history. Please try again.' });
  }
  const priorCount = (priorSubs || []).length;
  if (priorCount >= MAX_DRAFTS) {
    return res.status(400).json({ error: `You've reached the maximum of ${MAX_DRAFTS} drafts for this task.` });
  }
  const draftVersion = priorCount + 1;

  const questions = task.questions as FeedbackQuestion[];
  const submitted = sanitiseAnswers(answers);
  const invalidOptionQuestionIds = invalidMcOptionQuestionIds(questions, submitted);
  if (invalidOptionQuestionIds.length > 0) {
    return res.status(400).json({
      code: 'INVALID_OPTION_SELECTION',
      error: 'One or more selected answer options is invalid. Refresh the task and try again.',
    });
  }
  // A text question is answered when it has text; an MC question when an option
  // is selected.
  const wasAnswered = (q: FeedbackQuestion): boolean => {
    const a = submitted.get(q.id);
    if (!a) return false;
    return q.type === 'multiple_choice' ? !!a.selected_option_id : !!a.text.trim();
  };
  if (!questions.some((q) => wasAnswered(q))) {
    return res.status(400).json({ error: 'Answer at least one question before getting feedback.' });
  }
  const latest = priorCount > 0 ? priorSubs![priorCount - 1] : null;
  if (latest && answersMatchLatest(questions, submitted, latest.answers)) {
    return res.status(409).json({
      code: 'UNCHANGED_DRAFT',
      error: 'Change at least one answer before getting new feedback. Your previous feedback is still available.',
    });
  }
  const totalChars = questions.reduce((n, q) => n + (submitted.get(q.id)?.text || '').length, 0);
  if (totalChars > MAX_TOTAL_CHARS) {
    return res.status(400).json({ error: 'Your answers are too long. Please shorten them and try again.' });
  }

  // Unchanged drafts are rejected above, before consuming a rate-limit entry or
  // making any model calls.
  const rateLimit = await checkAndLogRateLimit(supabase, user.id, {
    endpoint: 'generate-multi-feedback',
    perUserPerHour: 10,
    globalPerDay: 5000,
  });
  if (!rateLimit.ok) {
    if (rateLimit.retryAfterSeconds) res.setHeader('Retry-After', String(rateLimit.retryAfterSeconds));
    return res.status(429).json({ error: rateLimit.reason || 'Rate limit exceeded.' });
  }

  // Shared per-submission context (built once; reused across questions).
  const course = task.course || null;
  const discipline = course ? getDisciplineForCourse(course) : null;
  const gradYear = (user.user_metadata as any)?.graduation_year;
  const yearLevel = typeof gradYear === 'number' ? currentYearLevelFromGraduationYear(gradYear) : null;
  const taskContext = buildTaskContextSnapshot(task as any);
  const outcomeContext = buildFeedbackOutcomeContext(task.outcomes);
  const outcomeContextForQuestion = (question: FeedbackQuestion) => {
    const ids = Array.isArray(question.outcome_ids)
      ? new Set(question.outcome_ids)
      : null;
    return buildFeedbackOutcomeContext(
      ids
        ? outcomeContext.outcomes.filter((outcome) => ids.has(outcome.id))
        : outcomeContext.outcomes,
    );
  };
  const feedbackGuidance = task.feedback_guidance ?? task.notes ?? null;
  const holisticSystem = buildSystemPrompt(course || undefined, discipline || undefined, yearLevel || undefined);
  const readiness = await readSkillProfile(supabase, user.id, discipline || 'General');

  try {
    const client = process.env.ANTHROPIC_API_KEY
      ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 0 })
      : undefined;

    const t0 = Date.now();
    // Collect per-question errors so an all-fail can report WHY (not just 502).
    const qErrors: string[] = [];
    const results = await Promise.all(questions.map((q) => {
      // MC is objective — mark it deterministically, no LLM call.
      if (q.type === 'multiple_choice') {
        return Promise.resolve(markMcQuestion(q, submitted.get(q.id)));
      }
      // Exam-style hidden criteria are not part of the student's formative
      // context. Omitting them from generation prevents both direct
      // criterion-card disclosure and close paraphrases leaking through the
      // holistic fields. The teacher still sees the original criteria when
      // marking after submission.
      const feedbackQuestion = task.hide_criteria_from_students
        ? { ...q, criteria_text: undefined, criteria_structured: undefined }
        : q;
      const questionOutcomeContext = outcomeContextForQuestion(q);
      const priorQuestionDrafts = (priorSubs || [])
        .filter((sub: any) => {
          const captured = sub.task_context;
          if (captured?.context_hash) return captured.context_hash === taskContext.context_hash;
          return taskContext.task_version === 1;
        })
        .map((sub: any) => {
        const priorAnswer = Array.isArray(sub.answers)
          ? sub.answers.find((answer: any) => answer?.question_id === q.id)
          : null;
        const priorQuestionFeedback = Array.isArray(sub.feedback?.questions)
          ? sub.feedback.questions.find((item: any) => item?.question_id === q.id)
          : null;
        return {
          draft_text: typeof priorAnswer?.text === 'string' ? priorAnswer.text : '',
          feedback: priorQuestionFeedback || null,
          draft_version: Number(sub.draft_version) || 1,
        };
      }).filter((item: any) => item.draft_text.trim());
      return generateQuestionFeedback({
        client,
        question: feedbackQuestion,
        answerText: submitted.get(q.id)?.text || '',
        course,
        discipline,
        yearLevel,
        outcomes: questionOutcomeContext.lines,
        outcomeIds: questionOutcomeContext.traceIds,
        sharedInstructions: task.instructions || null,
        unavailableAttachmentCount:
          (Array.isArray(task.teacher_attachments) ? task.teacher_attachments.length : 0)
          + (Array.isArray(q.attachments) ? q.attachments.length : 0)
          + (Array.isArray(student_attachments) ? student_attachments.length : 0),
        teacherNotes: null,
        feedbackGuidance,
        taskType: task.task_type || null,
        priorDrafts: priorQuestionDrafts,
        draftVersion,
        holisticSystem,
        readiness,
        onError: (err, stage) => {
          qErrors.push(`${stage}: ${(err as any)?.message || String(err)}`);
          captureError(err, { stage, task_id, user_id: user.id, question_id: q.id });
        },
      });
    }));
    console.log('[generate-multi-feedback] (', questions.length, 'questions) in', Date.now() - t0, 'ms');

    // Never consume a draft with a hole in its feedback. Blank, unattempted
    // questions may remain empty; every attempted question is load-bearing.
    const attemptedQuestionIds = questions.filter(wasAnswered).map((q) => q.id);
    const failedQuestionIds = failedAttemptedQuestionIds(results, attemptedQuestionIds);
    if (failedQuestionIds.length) {
      console.error(
        '[generate-multi-feedback] attempted question feedback failed:',
        failedQuestionIds.join(', '),
        qErrors.join(' | ') || '(no error captured)',
      );
      return res.status(502).json({
        error: 'Could not generate feedback. Please try again — your work was not lost.',
        detail: qErrors[0] || undefined,
      });
    }

    // Per-question student-facing feedback (skill_assessment stripped — system-only).
    const questionFeedback = results.map((result) => {
      const { skill_assessment, _teacher_trace, ...shown } = result as any;
      return shown;
    });
    const coupledSkillAssessment = aggregateSkillAssessments(
      results.map((r) => r.skill_assessment || []),
    );
    const questionTraces = results.map((result, index) => {
      const question = questions[index];
      const questionOutcomeContext = outcomeContextForQuestion(question);
      const answer = submitted.get(question.id)?.text || '';
      const compiled = compileFeedbackGuidance(feedbackGuidance, {
        target: { questionId: question.id },
        sources: {
          taskSource: [
            task.instructions || '',
            question.text,
          ].filter(Boolean).join('\n'),
          // Use exactly the same visible criteria context that generation saw.
          // Hidden exam-style criteria cannot retroactively make a guidance
          // priority look supported in the stored trace.
          criteriaSource: task.hide_criteria_from_students
            ? null
            : question.criteria_text || null,
          draft: answer,
        },
      });
      const traceResult = (result as any)._teacher_trace
        || buildUnobservedTeacherTrace({
          guidanceReferences: compiled.traceItems,
          ignoredGuidanceIds: compiled.ignoredAuthorityDirectiveIds,
          outcomeIds: questionOutcomeContext.traceIds,
        });
      return {
        question_id: question.id,
        trace: buildFeedbackTraceEnvelope({
          trace: traceResult,
          guidanceHash: compiled.hash,
          guidanceReferences: compiled.traceItems,
          outcomeReferences: questionOutcomeContext.references,
        }),
      };
    });
    const feedbackTrace = {
      schema_version: 1,
      kind: 'multi_question',
      task_version: taskContext.task_version,
      questions: questionTraces,
    };

    const feedback = { kind: 'multi_question', questions: questionFeedback };

    // Self-describing per-question answer snapshot (question_text + marks frozen
    // at submit), parallel to the exam `answers` shape so the marking screen and
    // the graded view consume it unchanged.
    const answerRows = questions.map((q) => {
      const a = submitted.get(q.id);
      if (q.type === 'multiple_choice') {
        const selId = a?.selected_option_id || null;
        const selOpt = selId ? (q.options || []).find((o) => o.id === selId) : null;
        return {
          question_id: q.id,
          question_text: q.text,
          marks: q.marks,
          type: 'multiple_choice' as const,
          selected_option_id: selOpt ? selOpt.id : null,
          selected_option_text: selOpt ? selOpt.text : null,
        };
      }
      return {
        question_id: q.id,
        question_text: q.text,
        marks: q.marks,
        type: 'text' as const,
        text: a?.text || '',
      };
    });
    const draftText = serializeExamAnswers(answerRows as any);
    const skillAssessment = await resolveGuidanceIndependentSkillAssessment({
      guidance: feedbackGuidance,
      coupledAssessment: coupledSkillAssessment,
      generateIndependent: async () => {
        const cleanSignals = await generateInsightsSignals({
          course,
          question: questions.map((question, index) => {
            const visibleCriteria = task.hide_criteria_from_students
              ? ''
              : String(question.criteria_text || '').trim();
            return [
              `Question ${index + 1}: ${question.text}`,
              visibleCriteria ? `Visible criteria:\n${visibleCriteria}` : '',
            ].filter(Boolean).join('\n');
          }).join('\n\n'),
          draft: draftText,
          family: 'writing',
          outcomes: outcomeContext.text,
        });
        return cleanSignals.skill_assessment;
      },
      onIndependentError: (error) => {
        captureError(error, {
          stage: 'skill-assessment-independent-multi',
          task_id,
          user_id: user.id,
        });
      },
    });

    const successPayload = {
      feedback,
      answers: answerRows,
      meta: {
        course,
        title: task.title || null,
        task_id,
        draftVersion,
        maxDrafts: MAX_DRAFTS,
        taskContext: taskContextPublicMeta(taskContext),
      },
    };

    const { data: insertedSub, error: insertErr } = await supabase.from('submissions').insert({
      student_id: user.id,
      task_id,
      question: task.question || null,
      course,
      draft_text: draftText,
      answers: answerRows,
      feedback,
      task_context: taskContext,
      feedback_trace: feedbackTrace,
      skill_assessment: skillAssessment,
      draft_version: draftVersion,
      keystroke_count: typeof keystroke_count === 'number' ? keystroke_count : null,
      paste_attempts_blocked: typeof paste_attempts_blocked === 'number' ? paste_attempts_blocked : null,
      typing_session_count: typeof typing_session_count === 'number' ? typing_session_count : null,
      total_typing_time_ms: typeof total_typing_time_ms === 'number' ? total_typing_time_ms : null,
      time_to_first_keystroke_ms: typeof time_to_first_keystroke_ms === 'number' ? time_to_first_keystroke_ms : null,
      student_attachments: Array.isArray(student_attachments) ? student_attachments.slice(0, 5) : [],
    }).select('id').single();
    // 23505 = a concurrent/duplicate submit already stored this draft_version
    // (double-click). Return the persisted winner and leave its request
    // responsible for side-effects; never run them twice from the loser.
    if (insertErr && (insertErr as any).code === '23505') {
      console.warn('[generate-multi-feedback] duplicate draft insert ignored (idempotent)', { task_id, user_id: user.id, draftVersion });
      const { data: persistedWinner, error: winnerErr } = await supabase
        .from('submissions')
        .select('feedback, answers, draft_version, submitted_for_marking, task_context')
        .eq('student_id', user.id)
        .eq('task_id', task_id)
        .eq('draft_version', draftVersion)
        .limit(1)
        .maybeSingle();
      if (winnerErr || !persistedWinner) {
        captureError(winnerErr || new Error('Duplicate winner not found'), {
          stage: 'submission-duplicate-read-multi',
          task_id,
          user_id: user.id,
        });
        return res.status(500).json({ error: 'Your submission was saved, but could not be reloaded. Please refresh.' });
      }
      if (
        persistedWinner.submitted_for_marking === true
        || persistedWinner.feedback?.kind !== 'multi_question'
        || !Array.isArray(persistedWinner.feedback?.questions)
      ) {
        return res.status(409).json({
          code: 'SUBMISSION_STATE_CHANGED',
          error: 'This task was submitted or changed in another tab. Refresh to see its current state.',
        });
      }
      return res.status(200).json({
        feedback: persistedWinner.feedback,
        answers: persistedWinner.answers,
        meta: {
          ...successPayload.meta,
          draftVersion: Number(persistedWinner.draft_version) || draftVersion,
          taskContext: taskContextPublicMeta(persistedWinner.task_context),
        },
      });
    }
    if (insertErr) {
      captureError(insertErr, { stage: 'submission-insert-multi', task_id, user_id: user.id });
      return res.status(500).json({ error: 'Could not save your submission. Please try again.' });
    }

    // Post-submission side effects — each swallows its own error, but must finish
    // before responding (Vercel freezes the instance once the response is sent).
    const bgWrites: PromiseLike<unknown>[] = [];

    if (Array.isArray(skillAssessment) && skillAssessment.length > 0) {
      bgWrites.push(
        recordSkillSignals({
          supabase,
          studentId: user.id,
          discipline: discipline || 'General',
          family: 'writing',
          assessment: skillAssessment,
          submissionId: insertedSub?.id,
          taskId: task_id || null,
        }).catch((err) => captureError(err, { stage: 'skill-rollup-multi', user_id: user.id, task_id }))
      );
    }

    bgWrites.push(
      supabase.from('student_profile_synthesis')
        .update({ stale: true })
        .eq('student_id', user.id)
        .then(({ error }) => { if (error) captureError(error, { stage: 'profile-cache-invalidate', user_id: user.id }); })
    );

    bgWrites.push(
      supabase.from('draft_autosaves')
        .delete()
        .eq('student_id', user.id)
        .eq('task_id', task_id)
        .then(({ error }) => { if (error) captureError(error, { stage: 'autosave-clear', task_id, user_id: user.id }); })
    );

    bgWrites.push(
      postCompletionIfLinked({
        taskId: task_id,
        studentId: user.id,
        comment: `Draft ${draftVersion} submitted via ProofReady`,
      }).catch((err) => captureError(err, { stage: 'ags-passback', task_id, user_id: user.id }))
    );

    await Promise.allSettled(bgWrites);

    return res.status(200).json(successPayload);
  } catch (err: any) {
    captureError(err, { stage: 'top-level-multi', task_id, user_id: user.id });
    return res.status(500).json({ error: 'Failed to generate feedback. Please try again.' });
  }
});
