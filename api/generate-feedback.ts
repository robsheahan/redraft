import Anthropic from '@anthropic-ai/sdk';
import { buildSystemPrompt, buildUserPrompt } from '../prompts/feedback-system.js';
import { getSupabase } from '../lib/auth.js';
import {
  getDisciplineForCourse,
  getExactNesaCourse,
  skillDiscipline,
} from '../data/nesa-courses.js';
import { currentYearLevelFromGraduationYear } from '../data/nesa-reference.js';
import {
  acceptedInlineAnnotations,
  generateInlineSuggestions,
  inlinePlanTextsFromFeedback,
  inlineStrengthPlanTextsFromFeedback,
} from '../lib/generate-inline-suggestions.js';
import { extractTaskVerbs } from '../lib/task-verbs.js';
import { checkAndLogRateLimit } from '../lib/rate-limit.js';
import { captureError } from '../lib/sentry.js';
import { looksLikeBandRubric, stripBandLabels } from '../lib/rubric-detect.js';
import { postCompletionIfLinked } from '../lib/lti/ags.js';
import { recordSkillSignals, readSkillProfile } from '../lib/skill-profile.js';
import { capLen, sanitizeLabel } from '../lib/prompt-safety.js';
import { withHandler } from '../lib/with-handler.js';
import { buildWrittenTaskDescription } from '../lib/feedback-context.js';
import { generateGoldWrittenFeedback } from '../lib/feedback-quality.js';
import { addStableCriterionIds, formatStructuredRubricForFeedback } from '../lib/feedback-criteria.js';
import {
  compileFeedbackGuidance,
  type FeedbackGuidanceInput,
} from '../lib/feedback-guidance.js';
import { buildFeedbackOutcomeContext } from '../lib/feedback-outcome-context.js';
import {
  buildFeedbackTraceEnvelope,
  extractTeacherTrace,
} from '../lib/feedback-trace.js';
import {
  buildTaskContextSnapshot,
  taskContextPublicMeta,
  type TaskContextSnapshot,
} from '../lib/task-context.js';
import { generateInsightsSignals } from '../lib/insights-signals-feedback.js';
import { resolveGuidanceIndependentSkillAssessment } from '../lib/guidance-independent-skills.js';

type StoredFeedbackTaskRoute = {
  task_mode?: unknown;
  subject_type?: unknown;
  questions?: unknown;
};

/**
 * The scalar written endpoint is deliberately narrower than the task table:
 * only a take-home written task with one scalar question belongs here. Keeping
 * this server-side prevents a forged/stale client request from routing maths,
 * exams, quick tasks, or multi-question work through the wrong guardrails.
 */
export function writtenFeedbackTaskRouteError(task: StoredFeedbackTaskRoute): string | null {
  if (task.task_mode !== 'feedback_task') {
    return 'AI draft feedback is only available for take-home feedback tasks.';
  }
  if (task.subject_type !== 'essay') {
    return 'This task is not a single written-response task. Use the maths feedback route instead.';
  }
  if (Array.isArray(task.questions) && task.questions.length > 0) {
    return 'This task has multiple questions. Use the multi-question feedback route instead.';
  }
  return null;
}

export default withHandler({ methods: ['POST'], label: 'generate-feedback' }, async (req, res, ctx) => {
  const user = ctx.user!;
  const { question, course, criteria, criteria_text, outcomes, draft, notes, task_id, task_title, task_type,
    own_task_id, own_task_title, own_task_class_id, student_attachments,
    keystroke_count, paste_attempts_blocked, typing_session_count, total_typing_time_ms, time_to_first_keystroke_ms } = req.body;

  if (!draft) return res.status(400).json({ error: 'A draft is required.' });
  // When submitting against a task, only the task_id is needed — we read the
  // question, criteria and other fields from the DB. The "own task" flow
  // requires question + criteria_text directly.
  if (!task_id && !question) {
    return res.status(400).json({ error: 'Task id or a question is required.' });
  }

  // Lock: if the student already has a graded submission OR a
  // submitted-for-marking submission for this task, further drafts are
  // blocked.
  if (user && task_id) {
    // .limit(1) matters: without it maybeSingle() returns {data:null, error} when
    // MORE than one row matches (e.g. a teacher graded two draft rows), which
    // would silently unlock the task. And any read error fails CLOSED — we must
    // never let a transient DB error bypass the lock.
    const { data: locked, error: lockErr } = await getSupabase()
      .from('submissions')
      .select('id, graded_at, submitted_for_marking')
      .eq('student_id', user.id)
      .eq('task_id', task_id)
      .or('graded_at.not.is.null,submitted_for_marking.eq.true')
      .limit(1)
      .maybeSingle();
    if (lockErr) {
      captureError(lockErr, { stage: 'lock-check', task_id, user_id: user.id });
      return res.status(403).json({ error: 'Could not confirm this task is still open for drafts. Please try again in a moment.' });
    }
    if (locked) {
      const reason = locked.graded_at
        ? 'This task has been marked by your teacher. You cannot submit further drafts.'
        : 'You have already submitted this task for marking. AI feedback is disabled until your teacher marks it.';
      return res.status(403).json({ error: reason });
    }
  }

  // Draft sanity limits: cheap rejection before we pay Anthropic for nonsense
  const draftStr = String(draft);
  if (draftStr.trim().length < 50) {
    return res.status(400).json({ error: 'Your draft is too short for meaningful feedback — write at least a paragraph and try again.' });
  }
  if (draftStr.length > 30000) {
    return res.status(400).json({ error: 'Your draft is too long. Please shorten it to under 30,000 characters.' });
  }

  const isOwnTaskSubmission = !task_id;

  // Resubmission handling: cap at 3 drafts per student per task
  const MAX_DRAFTS = 3;
  let draftVersion = 1;
  let priorDrafts: Array<{
    draft_text: string;
    feedback: any;
    draft_version: number;
    task_context?: TaskContextSnapshot | null;
  }> = [];

  // If a task_id was provided, load task + verify access + pull server-side fields
  let resolvedTask: any = null;
  let teacherNotes = notes || null;
  let resolvedQuestion = question || null;
  let resolvedCourse = course || null;
  let resolvedCriteriaText = criteria_text || null;
  let resolvedTaskType = req.body?.task_type || null;
  let resolvedCriteria = criteria || [];
  let resolvedOutcomes = outcomes || [];
  let resolvedTitle = task_title || null;
  let resolvedTotalMarks = req.body?.total_marks ?? null;
  let resolvedFeedbackGuidance: FeedbackGuidanceInput = notes || null;
  let taskContext: TaskContextSnapshot | null = null;

  // Daily "distinct tasks started today" count for the per-day caps. Counts the
  // distinct tasks (teacher task_id or own_task_id) this student STARTED — i.e.
  // submitted draft 1 of — in the last 24h. Drafts 2-3 of an already-started
  // task carry draft_version > 1 and so don't inflate the count. Returns -1 on a
  // read error (fail-open — the per-hour + global caps still protect spend).
  async function distinctTasksStartedToday(column: 'task_id' | 'own_task_id'): Promise<number> {
    const sb = getSupabase();
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data, error } = await sb
      .from('submissions')
      .select(column)
      .eq('student_id', user!.id)
      .eq('draft_version', 1)
      .gte('created_at', oneDayAgo)
      .not(column, 'is', null);
    if (error) {
      console.warn('[daily-cap] distinct-task count failed, allowing:', error.message);
      return -1;
    }
    return new Set((data || []).map((r: any) => r[column])).size;
  }

  if (user && task_id) {
    const supabase = getSupabase();
    const { data: task } = await supabase.from('tasks').select('*').eq('id', task_id).maybeSingle();
    if (!task) return res.status(404).json({ error: 'Task not found.' });
    if (!task.published_at) return res.status(400).json({ error: 'This task is a draft and not yet open for submissions.' });
    const routeError = writtenFeedbackTaskRouteError(task);
    if (routeError) return res.status(400).json({ error: routeError });

    // Student must be a member of the task's class
    const { data: membership } = await supabase
      .from('class_members').select('student_id').eq('class_id', task.class_id).eq('student_id', user.id).maybeSingle();
    if (!membership) return res.status(403).json({ error: 'You are not a member of this task\'s class.' });

    resolvedTask = task;
    resolvedQuestion = task.question;
    resolvedCourse = task.course || null;
    resolvedCriteriaText = task.criteria_text || null;
    resolvedCriteria = task.criteria || [];
    resolvedOutcomes = task.outcomes || [];
    resolvedTaskType = task.task_type || null;
    resolvedTitle = task.title || null;
    resolvedTotalMarks = task.total_marks ?? null;
    teacherNotes = task.notes || null;
    resolvedFeedbackGuidance = task.feedback_guidance ?? task.notes ?? null;
    taskContext = buildTaskContextSnapshot(task as any);

    // Fail closed: if we can't read the prior drafts we can't enforce the
    // 3-draft cap or the daily distinct-task cap — return 500 BEFORE spending
    // an Anthropic call rather than skipping the caps.
    const { data: priorSubs, error: priorErr } = await supabase
      .from('submissions')
      .select('draft_text, feedback, draft_version, task_context')
      .eq('student_id', user.id)
      .eq('task_id', task_id)
      .order('draft_version', { ascending: true });
    if (priorErr) {
      captureError(priorErr, { stage: 'prior-drafts-read', task_id, user_id: user.id });
      return res.status(500).json({ error: 'Could not check your draft history. Please try again.' });
    }
    priorDrafts = priorSubs || [];
    if (priorDrafts.length >= MAX_DRAFTS) {
      return res.status(400).json({
        error: `You've reached the maximum of ${MAX_DRAFTS} drafts for this task.`,
      });
    }
    draftVersion = priorDrafts.length + 1;

    // Daily cap: a student can START up to 5 distinct class tasks per day.
    // Adding drafts 2-3 to an already-started task does not count.
    if (priorDrafts.length === 0 && (await distinctTasksStartedToday('task_id')) >= 5) {
      return res.status(429).json({
        error: "You've started 5 different class tasks today — that's the daily limit. You can still add more drafts to a task you've already started, or come back tomorrow.",
      });
    }
  } else if (user && isOwnTaskSubmission) {
    const supabase = getSupabase();
    if (!own_task_id || !own_task_title) {
      return res.status(400).json({ error: 'Give your own task a title before getting feedback.' });
    }
    if (!String(resolvedQuestion || '').trim()) {
      return res.status(400).json({ error: 'Enter the full task question before getting feedback.' });
    }
    if (!String(resolvedCourse || '').trim()) {
      return res.status(400).json({ error: 'Choose a course before getting feedback.' });
    }
    const canonicalOwnTaskCourse = getExactNesaCourse(String(resolvedCourse));
    if (!canonicalOwnTaskCourse) {
      return res.status(400).json({ error: 'Choose a recognised course from the course list.' });
    }
    resolvedCourse = canonicalOwnTaskCourse.name;
    // Own-task authors no longer have to classify the expected response format.
    // buildWrittenTaskDescription infers a cautious hint from the actual
    // question and mark allocation, explicitly subordinate to the task wording.
    resolvedTaskType = null;
    resolvedTitle = own_task_title;

    // Drafts of this own task share a stable own_task_id, so the same 3-draft
    // iterative model as teacher tasks applies. Fail closed on a read error —
    // never skip the caps and spend an Anthropic call blind.
    const { data: priorSubs, error: priorErr } = await supabase
      .from('submissions')
      .select('draft_text, feedback, draft_version')
      .eq('student_id', user.id)
      .eq('own_task_id', own_task_id)
      .order('draft_version', { ascending: true });
    if (priorErr) {
      captureError(priorErr, { stage: 'prior-drafts-read-own', own_task_id, user_id: user.id });
      return res.status(500).json({ error: 'Could not check your draft history. Please try again.' });
    }
    priorDrafts = priorSubs || [];
    if (priorDrafts.length >= MAX_DRAFTS) {
      return res.status(400).json({
        error: `You've reached the maximum of ${MAX_DRAFTS} drafts for this task.`,
      });
    }
    draftVersion = priorDrafts.length + 1;

    // Daily cap: a student can START up to 3 of their own tasks per day.
    if (priorDrafts.length === 0 && (await distinctTasksStartedToday('own_task_id')) >= 3) {
      return res.status(429).json({
        error: "You've started 3 of your own tasks today — that's the daily limit. You can still add more drafts to a task you've already started, or come back tomorrow.",
      });
    }
  }

  const priorDraftsForPrompt = taskContext
    ? priorDrafts.filter((submission) => {
        const captured = submission.task_context;
        if (captured?.context_hash) return captured.context_hash === taskContext!.context_hash;
        return taskContext!.task_version === 1;
      })
    : priorDrafts;

  // Reject an unchanged resubmission before consuming a rate-limit entry or
  // making model calls. Normalise line endings and outer whitespace because
  // those are transport/editor differences, not meaningful revisions.
  const latestDraft = priorDrafts.length > 0 ? priorDrafts[priorDrafts.length - 1].draft_text : null;
  const normaliseDraft = (value: unknown) => String(value ?? '').replace(/\r\n?/g, '\n').trim();
  if (latestDraft != null && normaliseDraft(latestDraft) === normaliseDraft(draftStr)) {
    return res.status(409).json({
      code: 'UNCHANGED_DRAFT',
      error: 'Change your draft before getting new feedback. Your previous feedback is still available.',
    });
  }

  // Rate limit / spend protection. This deliberately runs after draft-history
  // validation so blocked duplicates cost neither credits nor a rate-limit use.
  const rateLimit = await checkAndLogRateLimit(getSupabase(), user?.id || null, {
    endpoint: isOwnTaskSubmission ? 'generate-feedback-own' : 'generate-feedback',
    perUserPerHour: 10,
    globalPerDay: 5000,
  });
  if (!rateLimit.ok) {
    if (rateLimit.retryAfterSeconds) res.setHeader('Retry-After', String(rateLimit.retryAfterSeconds));
    return res.status(429).json({ error: rateLimit.reason || 'Rate limit exceeded. Please try again later.' });
  }

  // Own-task fields arrive from req.body, student-authored and unbounded. Cap
  // each (P10) and sanitise the course label that lands in the system prompt;
  // the prompt builders fence the rest as untrusted (via `untrusted` below).
  // Teacher-task fields come from the DB and stay as-is.
  if (isOwnTaskSubmission) {
    if (resolvedQuestion) resolvedQuestion = capLen(resolvedQuestion, 5000);
    if (resolvedCriteriaText) resolvedCriteriaText = capLen(resolvedCriteriaText, 10000);
    if (teacherNotes) teacherNotes = capLen(teacherNotes, 2000);
    if (resolvedCourse) resolvedCourse = sanitizeLabel(resolvedCourse, 80);
    if (resolvedTitle) resolvedTitle = capLen(resolvedTitle, 200);
    if (resolvedTotalMarks !== null && resolvedTotalMarks !== undefined && resolvedTotalMarks !== '') {
      const marks = Number(resolvedTotalMarks);
      if (!Number.isFinite(marks) || marks <= 0 || marks > 1000) {
        return res.status(400).json({ error: 'Total marks must be between 1 and 1000.' });
      }
      resolvedTotalMarks = marks;
    } else {
      resolvedTotalMarks = null;
    }
  }

  const taskVerbs = extractTaskVerbs(String(resolvedQuestion || ''));
  const taskVerb = taskVerbs[0] || null;

  const taskDescription = buildWrittenTaskDescription({
    course: resolvedCourse,
    sharedInstructions: resolvedTask?.instructions || null,
    question: String(resolvedQuestion || ''),
    totalMarks: resolvedTotalMarks,
    taskType: resolvedTaskType,
    unavailableAttachmentNames: Array.from({
      length:
        (Array.isArray(resolvedTask?.teacher_attachments) ? resolvedTask.teacher_attachments.length : 0)
        + (Array.isArray(student_attachments) ? student_attachments.length : 0),
    }, (_, index) => `Attachment ${index + 1}`),
  });

  const rawCriteriaText = resolvedCriteriaText || null;
  // In exam-style mode, teacher criteria are not student feedback context.
  // Exclude them from the generation prompt entirely; the teacher can still
  // use them when grading. This is safer than asking a model to read hidden
  // wording and merely promising not to repeat it.
  const hideCriteriaFromStudent = !!(resolvedTask && (resolvedTask as any).hide_criteria_from_students);
  const mappedCriteria = !rawCriteriaText && Array.isArray(resolvedCriteria)
    ? resolvedCriteria.map((c: any) => {
        const marksStr = String(c.marks || '0');
        const maxMarks = parseInt(marksStr.includes('-') ? marksStr.split('-')[1] : marksStr) || 0;
        return { name: c.name || '', description: c.name || '', maxMarks };
      })
    : [];

  // Band-style rubrics ("Grade A (21–25 marks): …", "Band 5 (17–20): …")
  // describe quality levels of the overall response, not separable
  // criteria. Two consequences:
  //   1. We strip the band labels and mark ranges before the criteria
  //      reach the model — otherwise it occasionally copy-pastes the
  //      label back at the student, violating the no-bands rule.
  //   2. Pass 2 still runs, but with a band-aware prompt that asks the
  //      model to synthesise the distinct quality dimensions described
  //      across the bands (e.g. "depth of analysis", "use of evidence")
  //      and give per-dimension strengths/improvements — no band labels.
  const structuredCriteria = formatStructuredRubricForFeedback(resolvedTask?.criteria_structured);
  const isBandRubric = structuredCriteria?.kind === 'band' || looksLikeBandRubric(rawCriteriaText);
  const visibleCriteriaCandidate = hideCriteriaFromStudent
    ? null
    : structuredCriteria?.text
      || (rawCriteriaText && isBandRubric
        ? stripBandLabels(rawCriteriaText)
        : rawCriteriaText)
      || (mappedCriteria.length
        ? mappedCriteria.map((criterion, index) =>
            `C${index + 1}. ${criterion.name}: ${criterion.description}`,
          ).join('\n')
        : null);
  const stableCriteria = addStableCriterionIds(
    visibleCriteriaCandidate,
    isBandRubric ? 'band' : 'criterion',
  );
  const criteriaTextForModel = stableCriteria?.text || null;
  const criteriaForModel: typeof mappedCriteria = [];
  const hasVisibleCriteria = !!(
    (criteriaTextForModel && criteriaTextForModel.trim())
    || criteriaForModel.length > 0
  );

  const outcomeContext = buildFeedbackOutcomeContext(resolvedOutcomes);
  const outcomesList = outcomeContext.lines;
  const feedbackGuidanceForModel = isOwnTaskSubmission
    ? null
    : resolvedFeedbackGuidance;
  const compiledGuidance = compileFeedbackGuidance(feedbackGuidanceForModel, {
    sources: {
      taskSource: taskDescription,
      criteriaSource: criteriaTextForModel,
      draft: draftStr,
    },
  });

  const discipline = resolvedCourse ? getDisciplineForCourse(resolvedCourse as string) : null;
  const gradYear = (user?.user_metadata as any)?.graduation_year;
  const yearLevel = typeof gradYear === 'number' ? currentYearLevelFromGraduationYear(gradYear) : null;
  const systemPrompt = buildSystemPrompt(
    resolvedCourse as string || undefined,
    discipline || undefined,
    yearLevel || undefined,
  );

  // Graduated feedback prompts (Clarke): read the student's skill profile so
  // Pass 1 can pitch each improvement at the right support level (reminder /
  // scaffold / example). Best-effort and read-side only — on no data or any
  // error readSkillProfile returns [], and the prompt falls back to scaffolded
  // prompts for everyone. Discipline matches the write path's rollup key.
  const readiness = user
    ? await readSkillProfile(getSupabase(), user.id, skillDiscipline(resolvedCourse as string))
    : [];

  const userPrompt = buildUserPrompt({
    taskDescription,
    taskVerb: taskVerb || undefined,
    taskVerbs: taskVerbs.length > 0 ? taskVerbs : undefined,
    outcomes: outcomesList,
    criteria: criteriaForModel,
    criteriaText: criteriaTextForModel || undefined,
    studentText: draft,
    teacherNotes: isOwnTaskSubmission ? (teacherNotes || undefined) : undefined,
    feedbackGuidance: feedbackGuidanceForModel,
    taskType: resolvedTaskType || undefined,
    priorDrafts: priorDraftsForPrompt.length > 0 ? priorDraftsForPrompt : undefined,
    draftVersion,
    readiness,
    untrusted: isOwnTaskSubmission,
  });

  try {
    const client = process.env.ANTHROPIC_API_KEY
      ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 0 })
      : undefined;

    // One validated diagnostic plan is the source of truth for strengths,
    // task/criteria alignment and revision actions. Inline notes are generated
    // afterwards from those exact action IDs, so every student-facing view
    // points back to the same diagnosis.
    const t0 = Date.now();
    let generated;
    try {
      generated = await generateGoldWrittenFeedback({
        client,
        system: systemPrompt,
        user: userPrompt,
        label: 'feedback:holistic',
        draft: draftStr,
        hiddenText: [hideCriteriaFromStudent ? rawCriteriaText : null, compiledGuidance.hiddenText]
          .filter(Boolean)
          .join('\n'),
        criteriaExpected: hasVisibleCriteria,
        taskSource: taskDescription,
        criteriaSource: criteriaTextForModel,
        outcomesSource: outcomeContext.text,
        expectedOutcomeIds: outcomeContext.traceIds,
        feedbackGuidance: feedbackGuidanceForModel,
        expectedCriterionIds: stableCriteria?.ids || [],
        isRevision: priorDraftsForPrompt.length > 0,
        allowFallback: true,
      });
    } catch (reason: any) {
      console.error('[generate-feedback] holistic quality gate failed:', reason?.message || reason);
      captureError(reason, { stage: 'holistic-quality', task_id, user_id: user?.id });
      return res.status(502).json({
        error: 'Could not generate reliable feedback. Please try again — your draft was not lost.',
      });
    }

    const extractedTrace = extractTeacherTrace(generated.value as Record<string, any>, {
      guidanceIds: compiledGuidance.guidanceIds,
      outcomeIds: outcomeContext.traceIds,
      draft: draftStr,
    });
    const initialFeedback = extractedTrace.studentValue as any;
    const feedbackTrace = buildFeedbackTraceEnvelope({
      trace: extractedTrace.trace,
      guidanceHash: compiledGuidance.hash,
      guidanceReferences: compiledGuidance.traceItems,
      outcomeReferences: outcomeContext.references,
    });
    const holisticImprovements = inlinePlanTextsFromFeedback(initialFeedback);
    const inlineResult = await generateInlineSuggestions(client, {
        taskDescription,
        untrustedTask: isOwnTaskSubmission,
        taskVerbs: taskVerbs.length > 0 ? taskVerbs : undefined,
        studentText: draft,
        holisticImprovements,
        strengthEvidenceQuotes: Array.isArray(initialFeedback.anchored_strengths)
          ? initialFeedback.anchored_strengths
              .map((item: any) => typeof item?.evidence_quote === 'string' ? item.evidence_quote : '')
              .filter(Boolean)
          : [],
        strengthPlanTexts: inlineStrengthPlanTextsFromFeedback(initialFeedback),
        courseName: resolvedCourse as string || undefined,
        discipline: discipline || undefined,
        yearLevel,
      });
    const inlineSuggestions = acceptedInlineAnnotations(inlineResult);
    if (inlineSuggestions === null) {
      const reason = new Error(inlineResult.error || 'Inline feedback provider failed');
      console.error('[generate-feedback] inline pass failed:', reason.message);
      captureError(reason, { stage: 'inline-feedback', task_id, user_id: user?.id });
      return res.status(502).json({
        error: 'Could not generate reliable feedback. Please try again — your draft was not lost.',
      });
    }
    console.log(
      '[generate-feedback] coherent generation settled in',
      (Date.now() - t0) + 'ms',
      'quality_attempts=',
      generated.qualityAttempts,
    );

    // Pull the skill read out of the holistic output — it's captured for the
    // skill database, never shown to the student. When teacher guidance was in
    // the holistic prompt, replace that coupled read with a separate,
    // guidance-free pass. A failed clean pass stores no rating; it must never
    // fall back to the guidance-exposed assessment.
    const {
      skill_assessment: coupledSkillAssessment,
      ...holisticFields
    } = initialFeedback;
    const skillAssessment = await resolveGuidanceIndependentSkillAssessment({
      guidance: feedbackGuidanceForModel,
      coupledAssessment: coupledSkillAssessment,
      generateIndependent: async () => {
        const cleanSignals = await generateInsightsSignals({
          course: resolvedCourse as string || null,
          question: [
            taskDescription,
            criteriaTextForModel
              ? `Visible marking criteria:\n${criteriaTextForModel}`
              : '',
          ].filter(Boolean).join('\n\n'),
          draft: draftStr,
          family: 'writing',
          outcomes: outcomeContext.text,
        });
        return cleanSignals.skill_assessment;
      },
      onIndependentError: (error) => {
        captureError(error, {
          stage: 'skill-assessment-independent-writing',
          task_id,
          user_id: user?.id,
        });
      },
    });

    const feedback = {
      ...holisticFields,
      inline_suggestions: inlineSuggestions,
      is_band_rubric: isBandRubric,
      generation: {
        feedback_version: 2,
        prompt_version: 'writing-gold-v2-2026-07-25',
        quality_attempts: generated.qualityAttempts,
        quality_gate_passed: true,
        provider: generated.providerResult.provider,
        model: generated.providerResult.model,
        fallback_from: generated.providerResult.fallback_from || null,
        task_type: resolvedTaskType || null,
        total_marks: resolvedTotalMarks || null,
        task_version: taskContext?.task_version || null,
      },
    };

    const successPayload = {
      feedback,
      draft_text: draft,
      meta: {
        taskVerb,
        taskVerbs,
        question: resolvedQuestion,
        course: resolvedCourse,
        title: resolvedTitle,
        task_id: task_id || null,
        draftVersion,
        maxDrafts: MAX_DRAFTS,
        taskContext: taskContextPublicMeta(taskContext),
      },
    };

    // Save submission if user is authenticated
    if (user) {
      const supabase = getSupabase();
      const { data: insertedSub, error: insertErr } = await supabase.from('submissions').insert({
        student_id: user.id,
        task_id: task_id || null,
        // Own-task columns are only written for own tasks — so a teacher-task
        // submission never references them, and teacher feedback keeps saving
        // even if the own-task migration hasn't been applied yet.
        ...(isOwnTaskSubmission ? {
          own_task_id: own_task_id || null,
          own_task_title: own_task_title || null,
          own_task_class_id: own_task_class_id || null,
          own_task_criteria_text: resolvedCriteriaText || null,
        } : {}),
        question: resolvedQuestion,
        course: resolvedCourse || null,
        draft_text: draft,
        feedback,
        task_context: taskContext,
        feedback_trace: task_id ? feedbackTrace : null,
        skill_assessment: Array.isArray(skillAssessment) ? skillAssessment : null,
        draft_version: draftVersion,
        keystroke_count: typeof keystroke_count === 'number' ? keystroke_count : null,
        paste_attempts_blocked: typeof paste_attempts_blocked === 'number' ? paste_attempts_blocked : null,
        typing_session_count: typeof typing_session_count === 'number' ? typing_session_count : null,
        total_typing_time_ms: typeof total_typing_time_ms === 'number' ? total_typing_time_ms : null,
        time_to_first_keystroke_ms: typeof time_to_first_keystroke_ms === 'number' ? time_to_first_keystroke_ms : null,
        student_attachments: Array.isArray(student_attachments) ? student_attachments.slice(0, 5) : [],
      }).select('id').single();
      // 23505 = a concurrent/duplicate submit already stored this
      // draft_version (double-click). The unique index kept it from becoming a
      // second row. Return only the already-persisted feedback winner; a
      // concurrent final-submission row uses the same unique key and must never
      // be mistaken for generated feedback.
      if (insertErr && (insertErr as any).code === '23505') {
        console.warn('[generate-feedback] duplicate draft insert ignored (idempotent)', { task_id, user_id: user.id, draftVersion });
        let winnerQuery = supabase
          .from('submissions')
          .select('feedback, draft_text, question, course, draft_version, submitted_for_marking, own_task_title, task_context')
          .eq('student_id', user.id)
          .eq('draft_version', draftVersion);
        winnerQuery = task_id
          ? winnerQuery.eq('task_id', task_id)
          : winnerQuery.eq('own_task_id', own_task_id);
        const { data: persistedWinner, error: winnerErr } = await winnerQuery
          .limit(1)
          .maybeSingle();
        if (winnerErr || !persistedWinner) {
          captureError(winnerErr || new Error('Duplicate winner not found'), {
            stage: 'submission-duplicate-read',
            task_id,
            user_id: user.id,
          });
          return res.status(500).json({ error: 'Your submission was saved, but could not be reloaded. Please refresh.' });
        }
        if (
          persistedWinner.submitted_for_marking === true
          || !persistedWinner.feedback
          || typeof persistedWinner.feedback !== 'object'
          || persistedWinner.feedback.feedback_version !== 2
        ) {
          return res.status(409).json({
            code: 'SUBMISSION_STATE_CHANGED',
            error: 'This task was submitted or changed in another tab. Refresh to see its current state.',
          });
        }
        const persistedTaskVerbs = extractTaskVerbs(String(persistedWinner.question || ''));
        return res.status(200).json({
          feedback: persistedWinner.feedback,
          draft_text: persistedWinner.draft_text,
          meta: {
            ...successPayload.meta,
            question: persistedWinner.question ?? successPayload.meta.question,
            course: persistedWinner.course ?? successPayload.meta.course,
            title: persistedWinner.own_task_title ?? successPayload.meta.title,
            taskVerb: persistedTaskVerbs[0] || null,
            taskVerbs: persistedTaskVerbs,
            draftVersion: Number(persistedWinner.draft_version) || draftVersion,
            taskContext: taskContextPublicMeta(persistedWinner.task_context),
          },
        });
      }
      // Any other failure means the draft was never stored — surfacing it (as
      // the maths path does) beats silently returning feedback that the 3-draft
      // model and teacher marking will never see.
      if (insertErr) {
        captureError(insertErr, { stage: 'submission-insert', task_id, user_id: user.id });
        return res.status(500).json({ error: 'Could not save your submission. Please try again.' });
      }

      // Post-submission side effects. These must never affect the feedback the
      // student just received (each swallows its own error), but they DO need to
      // finish before we respond: on Vercel the instance is frozen once the
      // response is sent, which tears down any in-flight socket and surfaces as
      // `write ETIMEDOUT` / `TypeError: fetch failed`. So collect them and await
      // in parallel right before returning rather than firing and forgetting.
      const bgWrites: PromiseLike<unknown>[] = [];

      // Fold the skill read into the student's rollup (the skill database).
      if (Array.isArray(skillAssessment) && skillAssessment.length > 0) {
        bgWrites.push(
          recordSkillSignals({
            supabase,
            studentId: user.id,
            discipline: skillDiscipline(resolvedCourse as string),
            family: 'writing',
            assessment: skillAssessment,
            submissionId: insertedSub?.id,
            taskId: task_id || null,
          }).catch(err => captureError(err, { stage: 'skill-rollup', user_id: user.id, task_id }))
        );
      }

      // Mark the longitudinal profile stale — AI feedback is treated as a
      // quality signal alongside teacher marks. The row is kept (not deleted)
      // so the class summary still has last-known-good data; the read path
      // regenerates on next individual view.
      bgWrites.push(
        supabase.from('student_profile_synthesis')
          .update({ stale: true })
          .eq('student_id', user.id)
          .then(({ error }) => {
            if (error) captureError(error, { stage: 'profile-cache-invalidate', user_id: user.id });
          })
      );

      if (task_id) {
        bgWrites.push(
          supabase.from('draft_autosaves')
            .delete()
            .eq('student_id', user.id)
            .eq('task_id', task_id)
            .then(({ error }) => {
              if (error) captureError(error, { stage: 'autosave-clear', task_id, user_id: user.id });
            })
        );

        bgWrites.push(
          postCompletionIfLinked({
            taskId: task_id,
            studentId: user.id,
            comment: `Draft ${draftVersion} submitted via ProofReady`,
          }).catch(err => captureError(err, { stage: 'ags-passback', task_id, user_id: user.id }))
        );
      }

      await Promise.allSettled(bgWrites);
    }

    return res.status(200).json(successPayload);
  } catch (err: any) {
    captureError(err, { stage: 'top-level', task_id, user_id: user?.id });
    return res.status(500).json({ error: 'Failed to generate feedback. Please try again.' });
  }
});
