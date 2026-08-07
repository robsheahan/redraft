import type { VercelRequest, VercelResponse } from '@vercel/node';
import { authoritativeRole, getSupabase } from '../lib/auth.js';
import { postCompletionIfLinked } from '../lib/lti/ags.js';
import { captureError } from '../lib/sentry.js';
import { withHandler } from '../lib/with-handler.js';
import { mergeExamGrade } from '../lib/exam-submission.js';
import {
  parseCriterionMaximum,
  validateBandMark,
  validateCriterionMarks,
  validateTotalMark,
} from '../lib/grading-validation.js';

const EXAM_CRITERION_MARKS_KIND = 'exam_question_criteria';
const MAX_EXAM_CRITERIA = 12;
const MAX_EXAM_CRITERION_NOTE_CHARS = 1_000;
const MARK_EPSILON = 1e-9;

export interface ExamCriterionDefinition {
  criterion_id: string;
  name: string;
  max: number;
  details: string[];
}

export interface StoredExamCriterionMark extends ExamCriterionDefinition {
  mark: number;
  note?: string;
}

export interface StoredExamQuestionCriteria {
  question_id: string;
  criteria_text: string;
  question_mark: number;
  criteria: StoredExamCriterionMark[];
}

export interface StoredExamCriterionMarks {
  schema_version: 1;
  kind: typeof EXAM_CRITERION_MARKS_KIND;
  questions: StoredExamQuestionCriteria[];
}

interface CapturedExamQuestionCriteria {
  question_id: string;
  criteria_text: string;
  question_max: number;
  criteria: ExamCriterionDefinition[];
}

function record(value: unknown): Record<string, any> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, any>
    : null;
}

function finitePositive(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : null;
}

function sameMark(left: number, right: number): boolean {
  return Math.abs(left - right) <= MARK_EPSILON;
}

function cleanCriterionDetails(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((detail) => typeof detail === 'string' ? detail.trim() : '')
    .filter(Boolean)
    .slice(0, 12)
    .map((detail) => detail.slice(0, 1_500));
}

/**
 * Convert the immutable question rubric into stable, markable criterion rows.
 *
 * A verified criterion rubric keeps its captured C# ids (or receives a stable
 * order-derived C# id where the author supplied none). Band/unparsed rubrics
 * cannot be split into independently allocated marks safely, so they become one
 * C1 "Overall response" row bounded by the captured question maximum.
 */
function capturedCriterionDefinitions(
  question: Record<string, any>,
  questionMaximum: number,
): ExamCriterionDefinition[] {
  const structured = record(question.criteria_structured);
  const rows = structured?.format === 'criterion' && Array.isArray(structured.criteria)
    ? structured.criteria.slice(0, MAX_EXAM_CRITERIA)
    : [];
  if (rows.length) {
    const seen = new Set<string>();
    const criteria: ExamCriterionDefinition[] = [];
    let allocated = 0;
    for (let index = 0; index < rows.length; index++) {
      const row = record(rows[index]);
      if (!row) return fallback();
      const suppliedId = typeof row.id === 'string' ? row.id.trim().toUpperCase() : '';
      const criterionId = /^C\d{1,2}$/.test(suppliedId) ? suppliedId : `C${index + 1}`;
      const maximum = parseCriterionMaximum(row.range);
      if (
        seen.has(criterionId)
        || maximum === null
        || !Number.isFinite(maximum)
        || maximum <= 0
      ) {
        return fallback();
      }
      seen.add(criterionId);
      allocated += maximum;
      criteria.push({
        criterion_id: criterionId,
        name: typeof row.name === 'string' && row.name.trim()
          ? row.name.trim().slice(0, 300)
          : `Criterion ${index + 1}`,
        max: maximum,
        details: cleanCriterionDetails(row.details),
      });
    }
    if (sameMark(allocated, questionMaximum)) return criteria;
  }

  return fallback();

  function fallback(): ExamCriterionDefinition[] {
    return [{
      criterion_id: 'C1',
      name: 'Overall response against the captured criteria',
      max: questionMaximum,
      details: [],
    }];
  }
}

function capturedExamQuestionCriteria(
  taskContext: unknown,
  answers: unknown,
): { questions: CapturedExamQuestionCriteria[] } | { error: string } {
  const context = record(taskContext);
  // Context-less legacy exams retain their existing numeric-only workflow.
  if (!context) return { questions: [] };
  if (context.schema_version !== 1) {
    return { error: 'This submission has an unsupported captured task context.' };
  }
  if (context.task_mode !== 'marked_task') {
    return { questions: [] };
  }
  if (!Array.isArray(context.questions)) {
    return { error: 'This marked submission has no captured Summative Task questions.' };
  }

  const answerRows = Array.isArray(answers) ? answers : [];
  const answerById = new Map<string, Record<string, any>>();
  for (const answer of answerRows) {
    const row = record(answer);
    const questionId = typeof row?.question_id === 'string' ? row.question_id : '';
    if (questionId) answerById.set(questionId, row!);
  }

  const questions: CapturedExamQuestionCriteria[] = [];
  for (const rawQuestion of context.questions) {
    const question = record(rawQuestion);
    const questionId = typeof question?.id === 'string' ? question.id.trim() : '';
    if (!questionId || question?.type !== 'text') continue;
    const answer = answerById.get(questionId);
    if (!answer || answer.type !== 'text') continue;
    const criteriaText = typeof question.criteria_text === 'string'
      ? question.criteria_text.trim()
      : '';
    if (!criteriaText) continue;
    const questionMaximum = finitePositive(question.marks);
    if (questionMaximum === null) {
      return { error: `The captured criteria for question ${questionId} have no valid mark allocation.` };
    }
    if (
      typeof answer.marks !== 'number'
      || !Number.isFinite(answer.marks)
      || !sameMark(answer.marks, questionMaximum)
    ) {
      return {
        error: `The captured criteria for question ${questionId} do not match the stored submission.`,
      };
    }
    questions.push({
      question_id: questionId,
      criteria_text: criteriaText.slice(0, 5_000),
      question_max: questionMaximum,
      criteria: capturedCriterionDefinitions(question, questionMaximum),
    });
  }
  return { questions };
}

/**
 * Validate an exam criterion breakdown exclusively against the immutable
 * submission task_context. Criterion sums are authoritative: for each captured
 * criteria-backed question, the server derives the question mark from the sum
 * and rejects a conflicting numeric question_mark supplied by the client.
 */
export function validateExamCriterionMarks(
  rawCriterionMarks: unknown,
  taskContext: unknown,
  answers: unknown,
  rawQuestionMarks: unknown,
  options: {
    /**
     * Transitional compatibility for a grade saved by the former numeric-only
     * exam workflow. Only the handler may enable this, and only when the row was
     * already graded, criterion_marks was omitted, and the stored value is null.
     */
    allowLegacyNumericGrade?: boolean;
  } = {},
): {
  criterionMarks: StoredExamCriterionMarks | null;
  questionMarks: unknown;
} | { error: string } {
  const captured = capturedExamQuestionCriteria(taskContext, answers);
  if ('error' in captured) return captured;

  if (!captured.questions.length) {
    if (rawCriterionMarks !== null && rawCriterionMarks !== undefined) {
      return {
        error: 'This Summative Task submission has no captured per-question criteria to mark.',
      };
    }
    return { criterionMarks: null, questionMarks: rawQuestionMarks };
  }
  if (
    options.allowLegacyNumericGrade
    && (rawCriterionMarks === null || rawCriterionMarks === undefined)
  ) {
    return { criterionMarks: null, questionMarks: rawQuestionMarks };
  }

  const payload = record(rawCriterionMarks);
  if (
    !payload
    || payload.schema_version !== 1
    || payload.kind !== EXAM_CRITERION_MARKS_KIND
    || !Array.isArray(payload.questions)
  ) {
    return {
      error: 'Enter criterion marks for every criteria-backed written question before saving.',
    };
  }

  const expectedByQuestion = new Map(
    captured.questions.map((question) => [question.question_id, question]),
  );
  const suppliedByQuestion = new Map<string, Record<string, any>>();
  for (const rawQuestion of payload.questions) {
    const question = record(rawQuestion);
    const questionId = typeof question?.question_id === 'string'
      ? question.question_id.trim()
      : '';
    if (!questionId || !expectedByQuestion.has(questionId)) {
      return { error: 'criterion_marks contains an unknown or non-criteria question.' };
    }
    if (suppliedByQuestion.has(questionId)) {
      return { error: `criterion_marks contains duplicate question ${questionId}.` };
    }
    suppliedByQuestion.set(questionId, question!);
  }
  if (suppliedByQuestion.size !== expectedByQuestion.size) {
    return {
      error: 'Enter criterion marks for every criteria-backed written question before saving.',
    };
  }

  const storedQuestions: StoredExamQuestionCriteria[] = [];
  const derivedQuestionMarks = new Map<string, number>();
  for (const expected of captured.questions) {
    const supplied = suppliedByQuestion.get(expected.question_id)!;
    if (!Array.isArray(supplied.criteria)) {
      return { error: `Question ${expected.question_id} criterion marks must be an array.` };
    }
    const expectedById = new Map(
      expected.criteria.map((criterion) => [criterion.criterion_id, criterion]),
    );
    const suppliedById = new Map<string, Record<string, any>>();
    for (const rawMark of supplied.criteria) {
      const mark = record(rawMark);
      const criterionId = typeof mark?.criterion_id === 'string'
        ? mark.criterion_id.trim().toUpperCase()
        : '';
      if (!criterionId || !expectedById.has(criterionId)) {
        return {
          error: `Question ${expected.question_id} contains an unknown criterion id.`,
        };
      }
      if (suppliedById.has(criterionId)) {
        return {
          error: `Question ${expected.question_id} contains duplicate criterion ${criterionId}.`,
        };
      }
      suppliedById.set(criterionId, mark!);
    }
    if (suppliedById.size !== expectedById.size) {
      return {
        error: `Enter a mark for every criterion in question ${expected.question_id}.`,
      };
    }

    const marks: StoredExamCriterionMark[] = [];
    for (const definition of expected.criteria) {
      const suppliedMark = suppliedById.get(definition.criterion_id)!;
      if (
        typeof suppliedMark.mark !== 'number'
        || !Number.isFinite(suppliedMark.mark)
        || suppliedMark.mark < 0
      ) {
        return {
          error: `Enter a non-negative mark for ${expected.question_id} ${definition.criterion_id}.`,
        };
      }
      if (suppliedMark.mark > definition.max) {
        return {
          error: `${expected.question_id} ${definition.criterion_id} cannot exceed ${definition.max} marks.`,
        };
      }
      if (
        suppliedMark.note !== null
        && suppliedMark.note !== undefined
        && typeof suppliedMark.note !== 'string'
      ) {
        return {
          error: `${expected.question_id} ${definition.criterion_id} note must be text.`,
        };
      }
      const note = typeof suppliedMark.note === 'string' ? suppliedMark.note.trim() : '';
      if (note.length > MAX_EXAM_CRITERION_NOTE_CHARS) {
        return {
          error: `${expected.question_id} ${definition.criterion_id} note must be at most ${MAX_EXAM_CRITERION_NOTE_CHARS} characters.`,
        };
      }
      marks.push({
        ...definition,
        mark: suppliedMark.mark,
        ...(note ? { note } : {}),
      });
    }
    const questionMark = marks.reduce((sum, criterion) => sum + criterion.mark, 0);
    if (questionMark > expected.question_max + MARK_EPSILON) {
      return {
        error: `Criterion marks for question ${expected.question_id} exceed its ${expected.question_max} available marks.`,
      };
    }
    derivedQuestionMarks.set(expected.question_id, questionMark);
    storedQuestions.push({
      question_id: expected.question_id,
      criteria_text: expected.criteria_text,
      question_mark: questionMark,
      criteria: marks,
    });
  }

  const incomingQuestionMarks = Array.isArray(rawQuestionMarks) ? rawQuestionMarks : [];
  const seenCriterionQuestionMarks = new Set<string>();
  const untouchedQuestionMarks: unknown[] = [];
  for (const rawMark of incomingQuestionMarks) {
    const mark = record(rawMark);
    const questionId = typeof mark?.question_id === 'string'
      ? mark.question_id.trim()
      : '';
    const derived = derivedQuestionMarks.get(questionId);
    if (derived === undefined) {
      untouchedQuestionMarks.push(rawMark);
      continue;
    }
    if (seenCriterionQuestionMarks.has(questionId)) {
      return { error: `question_marks contains duplicate question ${questionId}.` };
    }
    seenCriterionQuestionMarks.add(questionId);
    if (
      typeof mark?.mark !== 'number'
      || !Number.isFinite(mark.mark)
      || !sameMark(mark.mark, derived)
    ) {
      return {
        error: `Question ${questionId} mark must equal its criterion-mark sum of ${derived}.`,
      };
    }
  }

  return {
    criterionMarks: {
      schema_version: 1,
      kind: EXAM_CRITERION_MARKS_KIND,
      questions: storedQuestions,
    },
    questionMarks: [
      ...untouchedQuestionMarks,
      ...Array.from(derivedQuestionMarks, ([question_id, mark]) => ({ question_id, mark })),
    ],
  };
}

export default withHandler({ methods: ['PUT'], label: 'submission-grade' }, async (req, res, ctx) => {
  const user = ctx.user!;
  if (authoritativeRole(user) !== 'teacher') {
    return res.status(403).json({ error: 'Teacher access is required.' });
  }

  const {
    submission_id,
    criterion_marks,
    total_mark,
    question_marks,
    teacher_comment,
    teacher_annotations,
    completion_status,
  } = req.body || {};

  if (!submission_id) return res.status(400).json({ error: 'submission_id is required.' });
  if (total_mark != null && typeof total_mark !== 'number') {
    return res.status(400).json({ error: 'total_mark must be a number.' });
  }
  if (teacher_annotations != null && !Array.isArray(teacher_annotations)) {
    return res.status(400).json({ error: 'teacher_annotations must be an array.' });
  }
  if (completion_status != null && completion_status !== 'completed') {
    return res.status(400).json({ error: 'completion_status must be "completed" or null.' });
  }

  const supabase = getSupabase();

  const { data: submission, error: subErr } = await supabase
    .from('submissions')
    .select('id, task_id, student_id, graded_at, answers, question_marks, criterion_marks, task_context, tasks(class_id, total_marks, criteria_structured, classes(teacher_id))')
    .eq('id', submission_id)
    .maybeSingle();
  if (subErr || !submission) return res.status(404).json({ error: 'Submission not found.' });

  const teacherId = (submission.tasks as any)?.classes?.teacher_id;
  if (teacherId !== user.id) {
    return res.status(403).json({ error: 'Only the class teacher can grade this submission.' });
  }

  // Partial-update semantics: a field ABSENT from the request body means "keep
  // what's stored"; a field explicitly present as null/empty means "clear it".
  // Without this, any re-grade that omitted a field nulled it out.
  const body = (req.body || {}) as Record<string, unknown>;
  const sent = (k: string) => Object.prototype.hasOwnProperty.call(body, k);
  const taskContext = (
    submission.task_context
    && typeof submission.task_context === 'object'
    && !Array.isArray(submission.task_context)
  ) ? submission.task_context as Record<string, unknown> : null;
  const capturedValue = (key: string, fallback: unknown): unknown =>
    taskContext && Object.prototype.hasOwnProperty.call(taskContext, key)
      ? taskContext[key]
      : fallback;

  // Multi-question exam grading. MC rows remain numeric and auto-marked. For a
  // written question with captured criteria, criterion marks are validated
  // against task_context and their sum becomes the authoritative question mark.
  const examAnswers: any[] | null = Array.isArray((submission as any).answers) && (submission as any).answers.length > 0
    ? (submission as any).answers
    : null;
  const isExamGrade = !!examAnswers;
  let mergedQuestionMarks: any[] | null = null;
  let computedTotal: number | null = null;
  let effectiveExamCriterionMarks: StoredExamCriterionMarks | null = null;
  if (isExamGrade) {
    const checkedCriteria = validateExamCriterionMarks(
      sent('criterion_marks') ? criterion_marks : (submission as any).criterion_marks,
      taskContext,
      examAnswers,
      question_marks,
      {
        // Grades saved before per-question breakdowns existed must remain
        // comment/re-markable. Omission preserves their numeric path; explicitly
        // sending a breakdown upgrades them and receives the full validation.
        allowLegacyNumericGrade: !!(
          submission.graded_at
          && !sent('criterion_marks')
          && (submission as any).criterion_marks == null
        ),
      },
    );
    if ('error' in checkedCriteria) {
      return res.status(400).json({ error: checkedCriteria.error });
    }
    effectiveExamCriterionMarks = checkedCriteria.criterionMarks;
    const merged = mergeExamGrade(
      examAnswers!,
      (submission as any).question_marks,
      checkedCriteria.questionMarks,
    );
    if ('error' in merged) return res.status(400).json({ error: merged.error });
    mergedQuestionMarks = merged.questionMarks;
    computedTotal = merged.total;
  }

  // Keep only annotations that anchor to a real answer (exam) — defensive against
  // a stale client. Non-exam annotations pass through unchanged.
  const cleanAnnotations = (isExamGrade && Array.isArray(teacher_annotations))
    ? teacher_annotations.filter((a: any) => !a?.question_id || examAnswers!.some((ans) => ans.question_id === a.question_id))
    : (teacher_annotations ?? null);

  const gradingTotal = capturedValue(
    'total_marks',
    (submission.tasks as any)?.total_marks,
  );
  const gradingRubric = capturedValue(
    'criteria_structured',
    (submission.tasks as any)?.criteria_structured,
  );

  let effectiveTotal = isExamGrade
    ? computedTotal
    : (sent('total_mark') ? (total_mark ?? null) : null);
  let effectiveCriterionMarks: unknown = criterion_marks;

  if (!isExamGrade && sent('criterion_marks') && Array.isArray(criterion_marks)) {
    const validated = validateCriterionMarks(criterion_marks, gradingRubric, gradingTotal);
    if ('error' in validated) return res.status(400).json({ error: validated.error });
    effectiveTotal = validated.total;
    effectiveCriterionMarks = validated.marks;
  } else if (!isExamGrade && sent('criterion_marks') && criterion_marks != null) {
    const rubricFormat = (gradingRubric as any)?.format;
    if (rubricFormat === 'band') {
      const bandMark = (criterion_marks as any).mark;
      const error = validateBandMark(
        criterion_marks,
        sent('total_mark') ? total_mark : bandMark,
        gradingTotal,
        gradingRubric,
      );
      if (error) return res.status(400).json({ error });
      effectiveTotal = bandMark;
    } else {
      return res.status(400).json({
        error: 'criterion_marks must match the task rubric format.',
      });
    }
  }
  if (!isExamGrade && sent('total_mark')) {
    const totalError = validateTotalMark(effectiveTotal, gradingTotal);
    if (totalError) return res.status(400).json({ error: totalError });
  }
  if (isExamGrade) {
    const totalError = validateTotalMark(computedTotal, gradingTotal);
    if (totalError) return res.status(400).json({ error: totalError });
  }

  const patch: Record<string, unknown> = { graded_by: user.id };
  if (isExamGrade) {
    // Exams: the server computes question marks and total. The normalized
    // criteria object contains only captured student-safe rubric wording plus
    // validated marks/notes; private task_context never crosses to students.
    patch.question_marks = mergedQuestionMarks;
    patch.total_mark = computedTotal;
    patch.criterion_marks = effectiveExamCriterionMarks;
    patch.completion_status = null;
  } else {
    if (sent('criterion_marks')) patch.criterion_marks = effectiveCriterionMarks ?? null;
    if (sent('total_mark') || (sent('criterion_marks') && criterion_marks != null)) {
      patch.total_mark = effectiveTotal;
    }
    if (sent('completion_status')) patch.completion_status = completion_status ?? null;
  }
  if (sent('teacher_comment')) patch.teacher_comment = teacher_comment ?? null;
  if (sent('teacher_annotations')) patch.teacher_annotations = cleanAnnotations;
  if (!submission.graded_at) patch.graded_at = new Date().toISOString();

  const { error: updateErr } = await supabase
    .from('submissions').update(patch).eq('id', submission_id);
  if (updateErr) return res.status(500).json({ error: updateErr.message });

  await supabase
    .from('draft_autosaves')
    .delete()
    .eq('student_id', submission.student_id)
    .eq('task_id', submission.task_id);

  // Mark the longitudinal profile stale (kept, not deleted) — new marking data
  // means the read path should refresh it on next individual view, while the
  // class summary keeps the last-known-good row in the meantime.
  const { error: profileCacheErr } = await supabase
    .from('student_profile_synthesis')
    .update({ stale: true })
    .eq('student_id', submission.student_id);
  if (profileCacheErr) {
    captureError(new Error(profileCacheErr.message), { stage: 'profile-cache-invalidate', submission_id });
  }

  const taskTotalMarks = gradingTotal;
  const gradeCleared = !isExamGrade && sent('total_mark') && total_mark == null;
  if (typeof effectiveTotal === 'number' && typeof taskTotalMarks === 'number' && taskTotalMarks > 0) {
    // Await before responding — on Vercel the instance freezes once the response
    // is sent, which would tear down this in-flight passback socket (surfaces as
    // `write ETIMEDOUT` / `fetch failed`). The .catch keeps it non-fatal.
    await postCompletionIfLinked({
      taskId: submission.task_id as string,
      studentId: submission.student_id as string,
      scoreGiven: effectiveTotal,
      scoreMaximum: taskTotalMarks,
      comment: `Graded by teacher: ${effectiveTotal}/${taskTotalMarks}`,
    }).catch(err => captureError(err, { stage: 'ags-grade-passback', submission_id }));
  } else if (gradeCleared) {
    // The teacher CLEARED the grade — the LMS must not keep showing the old
    // score. Post a score-less update (the AGS helper posts no-score /
    // Submitted / Pending when no scoreGiven is supplied) so Canvas reflects
    // the cleared state instead of a stale mark.
    await postCompletionIfLinked({
      taskId: submission.task_id as string,
      studentId: submission.student_id as string,
      comment: 'Grade cleared by teacher in ProofReady',
    }).catch(err => captureError(err, { stage: 'ags-grade-clear-passback', submission_id }));
  }

  return res.status(200).json({ ok: true });
});
