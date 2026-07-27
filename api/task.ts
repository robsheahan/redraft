import type { VercelRequest, VercelResponse } from '@vercel/node';
import { authoritativeRole, getSupabase, verifyAuth } from '../lib/auth.js';
import { captureError } from '../lib/sentry.js';
import { parseRubricWithAI } from '../lib/parse-rubric-with-ai.js';
import { withHandler } from '../lib/with-handler.js';
import { validateExamQuestions, studentTaskView, type ExamQuestion } from '../lib/exam-questions.js';
import { validateFeedbackQuestions, type FeedbackQuestion } from '../lib/feedback-questions.js';
import { validateMathsParts, studentPartsView, type MathsPart } from '../lib/maths-parts.js';
import { syncTaskToCanvas } from '../lib/lti/line-items.js';
import {
  inferCriteriaKind,
  normaliseOutcomeReferences,
  reuseGeneratedCriteriaIfUnchanged,
  type CriteriaKind,
  type GeneratedCriteriaCandidate,
  type ValidatedGeneratedCriteria,
} from '../lib/criteria-generation.js';
import {
  validateFeedbackGuidance,
  type StoredFeedbackGuidance,
} from '../lib/feedback-guidance.js';
import type { TaskOutcome } from '../lib/task-outcomes.js';
import { validateTaskOutcomesForSave } from '../lib/task-outcome-save.js';
import { resolveOutcomeCatalogueSelector } from '../lib/outcome-catalogue-config.js';
import { parseCriterionMaximum } from '../lib/grading-validation.js';
import type { StructuredRubric } from '../lib/parse-rubric-with-ai.js';

/**
 * Task CRUD under the classes redesign.
 *
 * Tasks always live inside a class. A task has a published_at timestamp:
 *   null     → draft, only visible to the teacher owner
 *   non-null → published, visible to class members
 *
 *   GET    /api/task?id=<uuid>      → fetch a task (teacher owner: full; student member: published + notes stripped)
 *   POST   /api/task                → create task inside a class (teacher owner only). Pass publish:true to publish immediately.
 *   PUT    /api/task                → update task (teacher owner only). Pass publish:true/false to toggle published_at.
 *   DELETE /api/task                → delete task + its submissions (teacher owner only)
 */

// auth:'none' — each sub-handler does its own verifyAuth + ownership checks.
export default withHandler(
  { methods: ['GET', 'POST', 'PUT', 'DELETE'], auth: 'none', label: 'task' },
  async (req, res) => {
    switch (req.method) {
      case 'GET':    return handleGet(req, res);
      case 'POST':   return handleCreate(req, res);
      case 'PUT':    return handleUpdate(req, res);
      case 'DELETE': return handleDelete(req, res);
    }
  },
);

type TaskMode = 'feedback_task' | 'marked_task' | 'quick_task';

/** Teacher task capabilities must come from service-controlled app_metadata. */
export function canManageTasks(
  user: { app_metadata?: Record<string, unknown> | null } | null | undefined,
): boolean {
  return authoritativeRole(user) === 'teacher';
}

/**
 * Validate and normalise the task_mode supplied by the client.
 *
 * The UI exposes "Quick task" plus an "Assessment task" parent choice:
 * take-home assessment → feedback_task; in-class exam → marked_task.
 *
 * Legacy clients that send student_feedback_enabled instead of task_mode
 * are tolerated for one transition: feedback_enabled=true → feedback_task,
 * false → quick_task.
 */
function resolveTaskMode(body: any): TaskMode {
  const raw = body && typeof body.task_mode === 'string' ? body.task_mode : null;
  if (raw === 'feedback_task' || raw === 'quick_task' || raw === 'marked_task') return raw;
  if (typeof body?.student_feedback_enabled === 'boolean') {
    return body.student_feedback_enabled ? 'feedback_task' : 'quick_task';
  }
  return 'feedback_task'; // default for legacy/unknown
}

const TASK_EDIT_FIELDS = new Set([
  'course', 'title', 'instructions', 'question', 'questions', 'parts', 'task_type',
  'total_marks', 'due_date', 'outcomes', 'criteria', 'criteria_text', 'notes',
  'typed_response_only', 'hide_criteria_from_students', 'task_mode',
  'completion_only', 'subject_type', 'marking_guideline', 'worked_solution',
  'lesson_builder', 'attachments', 'time_limit_minutes', 'allow_student_attachments',
  'feedback_guidance', 'syllabus_ref',
]);

const TASK_CONTENT_COLUMNS = new Set([
  'course', 'title', 'instructions', 'question', 'questions', 'parts', 'task_type',
  'total_marks', 'due_date', 'outcomes', 'criteria', 'criteria_text', 'notes',
  'typed_response_only', 'hide_criteria_from_students', 'task_mode',
  'completion_only', 'subject_type', 'marking_guideline', 'worked_solution',
  'lesson_builder', 'teacher_attachments', 'time_limit_minutes',
  'allow_student_attachments', 'feedback_guidance', 'syllabus_ref',
]);

function canonicalComparable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalComparable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, child]) => child !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, canonicalComparable(child)]),
    );
  }
  return value;
}

function sameStoredValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(canonicalComparable(left))
    === JSON.stringify(canonicalComparable(right));
}

function containsOfficialOutcomeSelection(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsOfficialOutcomeSelection);
  return !!value
    && typeof value === 'object'
    && (value as Record<string, unknown>).source === 'catalogue';
}

export function expectedCourseSyllabus(
  outcomes: unknown,
  course: unknown,
  env: Record<string, string | undefined> = process.env,
): {
  expectedSyllabusId: string | null;
} | {
  status: 400 | 503;
  code: string;
  error: string;
} {
  if (!containsOfficialOutcomeSelection(outcomes)) {
    return { expectedSyllabusId: null };
  }
  const selected = resolveOutcomeCatalogueSelector({ course }, env);
  if (selected.status === 'resolved') {
    return { expectedSyllabusId: selected.syllabusId };
  }
  if (selected.status === 'disabled') {
    return {
      status: 503,
      code: selected.code,
      error: 'Official outcome catalogue use has not been approved for this deployment.',
    };
  }
  if (selected.status === 'mapping_invalid') {
    return { status: 503, code: selected.code, error: selected.error };
  }
  if (selected.status === 'unconfigured') {
    return { status: 400, code: selected.code, error: selected.error };
  }
  return { status: 400, code: selected.code, error: selected.error };
}

/** Publishing alone is not a content edit and should not trigger the warning. */
export function isTaskEditRequest(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  return Object.keys(body as Record<string, unknown>).some((key) => TASK_EDIT_FIELDS.has(key));
}

export function taskUpdateNeedsStudentActivityConfirmation(
  started: boolean,
  body: unknown,
): boolean {
  if (!started || !isTaskEditRequest(body) || !body || typeof body !== 'object') return false;
  return (body as Record<string, unknown>).confirm_student_activity !== true;
}

export function normaliseExpectedTaskVersion(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const version = Number(value);
  return Number.isInteger(version) && version >= 1 ? version : null;
}

export function taskEditHasVersionConflict(
  contentEdit: boolean,
  expectedVersion: unknown,
  storedVersion: unknown,
): boolean {
  if (!contentEdit) return false;
  const expected = normaliseExpectedTaskVersion(expectedVersion);
  const stored = normaliseExpectedTaskVersion(storedVersion) || 1;
  return expected !== null && expected !== stored;
}

function validateGuidanceScopes(
  guidance: StoredFeedbackGuidance,
  questions: unknown,
  parts: unknown,
): string | null {
  const questionIds = new Set(
    (Array.isArray(questions) ? questions : [])
      .map((item: any) => typeof item?.id === 'string' ? item.id.trim() : '')
      .filter(Boolean),
  );
  const partIds = new Set(
    (Array.isArray(parts) ? parts : [])
      .map((item: any) => typeof item?.id === 'string' ? item.id.trim() : '')
      .filter(Boolean),
  );
  for (const item of guidance.items) {
    if (item.scope.kind === 'question' && !questionIds.has(item.scope.id)) {
      return `Feedback guidance references a question that no longer exists (${item.scope.id}).`;
    }
    if (item.scope.kind === 'part' && !partIds.has(item.scope.id)) {
      return `Feedback guidance references a maths part that no longer exists (${item.scope.id}).`;
    }
  }
  return null;
}

function rubricTotalMismatch(
  rubric: StructuredRubric | null,
  taskTotal: unknown,
): string | null {
  const expected = Number(taskTotal);
  if (!rubric || !Number.isFinite(expected) || expected <= 0) return null;
  if (rubric.format === 'criterion' && Array.isArray(rubric.criteria) && rubric.criteria.length) {
    const maxima = rubric.criteria.map((criterion) => parseCriterionMaximum(criterion.range));
    if (maxima.every((value): value is number => value !== null)) {
      const allocated = maxima.reduce((sum, value) => sum + value, 0);
      if (allocated !== expected) {
        return `The criterion allocations total ${allocated}, but the task total is ${expected}. Update the criteria or total marks.`;
      }
    }
  }
  if (rubric.format === 'band' && Array.isArray(rubric.bands) && rubric.bands.length) {
    const maxima = rubric.bands
      .map((band) => parseCriterionMaximum(band.range))
      .filter((value): value is number => value !== null);
    if (maxima.length && Math.max(...maxima) !== expected) {
      return `The rubric's highest mark is ${Math.max(...maxima)}, but the task total is ${expected}. Update the rubric or total marks.`;
    }
  }
  return null;
}

interface ResolvedCriteriaAuthoring {
  structured: StructuredRubric | null;
  generation: GeneratedCriteriaCandidate | null;
  generationMeta: {
    schema_version: 1;
    source: 'generated';
    rubric_kind: CriteriaKind;
    total_marks: number;
  } | null;
  warning: string | null;
}

type RubricParser = (rawText: string) => Promise<StructuredRubric | null>;

function storedCriteriaCandidate(
  value: ValidatedGeneratedCriteria,
): GeneratedCriteriaCandidate {
  return {
    schema_version: value.schema_version,
    rubric_kind: value.rubric_kind,
    task_requirements: value.task_requirements,
    criteria: value.criteria,
  };
}

async function resolveCriteriaAuthoring(opts: {
  criteriaText: unknown;
  criteriaGeneration: unknown;
  question: unknown;
  totalMarks: unknown;
  outcomes: TaskOutcome[];
}, parseRubric: RubricParser = parseRubricWithAI): Promise<ResolvedCriteriaAuthoring> {
  const text = typeof opts.criteriaText === 'string' ? opts.criteriaText.trim() : '';
  if (!text) {
    return {
      structured: null,
      generation: null,
      generationMeta: null,
      warning: null,
    };
  }
  const marks = Number(opts.totalMarks);
  if (Number.isInteger(marks) && marks >= 1 && marks <= 100) {
    const references = normaliseOutcomeReferences(opts.outcomes);
    if (references.ok) {
      const generated = reuseGeneratedCriteriaIfUnchanged({
        criteriaGeneration: opts.criteriaGeneration,
        criteriaText: text,
        expectedKind: inferCriteriaKind(marks, String(opts.question || '')),
        totalMarks: marks,
        outcomes: references.value,
        question: String(opts.question || ''),
      });
      if (generated) {
        return {
          structured: generated.criteria_structured,
          generation: storedCriteriaCandidate(generated),
          generationMeta: {
            schema_version: 1,
            source: 'generated',
            rubric_kind: generated.rubric_kind,
            total_marks: marks,
          },
          warning: null,
        };
      }
    }
  }
  const structured = await parseRubric(text);
  return {
    structured,
    generation: null,
    generationMeta: null,
    warning: structured
      ? null
      : 'The criteria were saved as text, but ProofReady could not verify their structure. Review the criteria preview before publishing.',
  };
}

function validateMappedOutcomeIds(
  rawIds: unknown,
  outcomes: TaskOutcome[],
  label: string,
): { ids: string[]; outcomes: TaskOutcome[]; explicit: boolean } | { error: string } {
  if (rawIds === undefined || rawIds === null) {
    return { ids: [], outcomes, explicit: false };
  }
  if (!Array.isArray(rawIds)) {
    return { error: `${label} has an invalid syllabus outcome mapping.` };
  }
  if (rawIds.length === 0) {
    return { ids: [], outcomes: [], explicit: true };
  }
  const byReference = new Map<string, TaskOutcome>();
  outcomes.forEach((outcome) => {
    byReference.set(outcome.id.toLowerCase(), outcome);
    if (outcome.code) byReference.set(outcome.code.toLowerCase(), outcome);
  });
  const selected: TaskOutcome[] = [];
  for (const value of rawIds) {
    const reference = typeof value === 'string' ? value.trim().toLowerCase() : '';
    const outcome = reference ? byReference.get(reference) : null;
    if (!outcome) return { error: `${label} references an unknown syllabus outcome.` };
    if (!selected.some((item) => item.id === outcome.id)) selected.push(outcome);
  }
  return {
    ids: selected.map((outcome) => outcome.id),
    outcomes: selected,
    explicit: true,
  };
}

type WrittenQuestionWithCriteria = {
  type: 'text' | 'multiple_choice';
  text: string;
  marks: number;
  outcome_ids?: string[];
  criteria_text?: string;
  criteria_structured?: unknown;
  criteria_generation?: unknown;
  criteria_generation_meta?: unknown;
};

export async function enrichWrittenQuestionCriteria<
  T extends WrittenQuestionWithCriteria,
>(
  questions: T[] | null,
  outcomes: TaskOutcome[],
  parseRubric: RubricParser = parseRubricWithAI,
): Promise<{
  questions: T[] | null;
  warnings: string[];
} | { error: string }> {
  if (!questions) return { questions: null, warnings: [] };
  const enriched: T[] = [];
  const warnings: string[] = [];
  for (let index = 0; index < questions.length; index++) {
    const question = questions[index];
    const mapping = validateMappedOutcomeIds(
      question.outcome_ids,
      outcomes,
      `Question ${index + 1}`,
    );
    if ('error' in mapping) return mapping;
    const next = {
      ...question,
    } as T;
    if (mapping.explicit) next.outcome_ids = mapping.ids;
    if (question.type === 'text' && question.criteria_text) {
      const resolved = await resolveCriteriaAuthoring({
        criteriaText: question.criteria_text,
        criteriaGeneration: question.criteria_generation,
        question: question.text,
        totalMarks: question.marks,
        outcomes: mapping.outcomes,
      }, parseRubric);
      const mismatch = rubricTotalMismatch(resolved.structured, question.marks);
      if (mismatch) return { error: `Question ${index + 1}: ${mismatch}` };
      next.criteria_structured = resolved.structured;
      if (resolved.generation) {
        next.criteria_generation = resolved.generation;
        next.criteria_generation_meta = resolved.generationMeta;
      } else {
        delete next.criteria_generation;
        delete next.criteria_generation_meta;
      }
      if (resolved.warning) {
        warnings.push(`Question ${index + 1}: ${resolved.warning}`);
      }
    }
    enriched.push(next);
  }
  return { questions: enriched, warnings };
}

function validateMathsPartOutcomeMappings(
  parts: MathsPart[] | null,
  outcomes: TaskOutcome[],
): { parts: MathsPart[] | null } | { error: string } {
  if (!parts) return { parts: null };
  const mapped: MathsPart[] = [];
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    const result = validateMappedOutcomeIds(
      part.outcome_ids,
      outcomes,
      `Part ${part.label || index + 1}`,
    );
    if ('error' in result) return result;
    mapped.push({
      ...part,
      ...(result.explicit ? { outcome_ids: result.ids } : {}),
    });
  }
  return { parts: mapped };
}

function validateExamQuestionOutcomeMappings(
  questions: ExamQuestion[] | null,
  outcomes: TaskOutcome[],
): { questions: ExamQuestion[] | null } | { error: string } {
  if (!questions) return { questions: null };
  const mapped: ExamQuestion[] = [];
  for (let index = 0; index < questions.length; index++) {
    const question = questions[index];
    const result = validateMappedOutcomeIds(
      question.outcome_ids,
      outcomes,
      `Question ${index + 1}`,
    );
    if ('error' in result) return result;
    mapped.push({
      ...question,
      ...(result.explicit ? { outcome_ids: result.ids } : {}),
    });
  }
  return { questions: mapped };
}

async function handleGet(req: VercelRequest, res: VercelResponse) {
  const user = await verifyAuth(req);
  if (!user) return res.status(401).json({ error: 'Not authenticated' });

  const id = (req.query.id as string || '').trim();
  if (!id) return res.status(400).json({ error: 'Task id is required.' });

  const supabase = getSupabase();
  const { data: task } = await supabase.from('tasks').select('*').eq('id', id).maybeSingle();
  if (!task) return res.status(404).json({ error: 'Task not found.' });

  const { data: cls } = await supabase
    .from('classes').select('id, name, course, teacher_id').eq('id', task.class_id).maybeSingle();
  if (!cls) return res.status(404).json({ error: 'Class for this task is missing.' });

  // Ownership alone is not an authorization role: pair it with the
  // service-controlled app_metadata claim so a student-owned legacy row cannot
  // unlock teacher projections.
  const isOwner = canManageTasks(user) && cls.teacher_id === user.id;
  let isMember = false;
  if (!isOwner) {
    const { data: m } = await supabase.from('class_members')
      .select('student_id').eq('class_id', cls.id).eq('student_id', user.id).maybeSingle();
    isMember = !!m;
  }
  if (!isOwner && !isMember) return res.status(403).json({ error: 'Not authorised to view this task.' });

  // Students can only see published tasks
  if (!isOwner && !task.published_at) {
    return res.status(404).json({ error: 'Task not found.' });
  }

  // Scrub teacher notes for non-owners
  let payload: any = { ...task };
  if (!isOwner) {
    delete payload.notes;
    delete payload.feedback_guidance;
    // Generation candidates are authoring provenance, not part of the student
    // rubric. They can contain requirement decompositions even when the visible
    // criteria are intentionally hidden.
    delete payload.criteria_generation;
    delete payload.criteria_generation_meta;
  }
  // The maths worked solution is the marker's correctness anchor — never sent to
  // a student, even post-grading (reveal-after-grading is a deliberate future
  // option). Strip unconditionally for non-owners: the hardest guarantee, not
  // dependent on subject_type or graded-status resolution below.
  if (!isOwner) delete payload.worked_solution;

  // Several student-facing reveals hinge on whether this student already has a
  // graded submission: criteria (hide_criteria_from_students), the maths marking
  // guideline, and the multi-question exam answer key. Resolve graded status
  // once, then apply each.
  const hasQuestions = Array.isArray((task as any).questions) && (task as any).questions.length > 0;
  if (!isOwner && (task.hide_criteria_from_students || task.subject_type === 'maths' || hasQuestions)) {
    const { data: gradedSub } = await supabase
      .from('submissions')
      .select('id')
      .eq('task_id', id)
      .eq('student_id', user.id)
      .not('graded_at', 'is', null)
      .limit(1)
      .maybeSingle();
    const isGraded = !!gradedSub;
    if (!isGraded) {
      if (task.hide_criteria_from_students) {
        payload.criteria_text = null;
        payload.criteria_structured = null;
        payload.criteria = [];
      }
      if (task.subject_type === 'maths') {
        payload.marking_guideline = null;
      }
    }
    // Multi-question exams: strip the MC answer key + scramble option order per
    // student. The key is revealed only once their submission is graded.
    if (hasQuestions) {
      payload = studentTaskView(payload, user.id, {
        revealAnswerKey: isGraded,
        hideCriteria: !!task.hide_criteria_from_students && !isGraded,
      });
    }
    // Multi-part maths: strip each part's worked_solution (always) + marking
    // guideline (pre-grade) — the per-part analogue of the single-question strip.
    if (task.subject_type === 'maths' && Array.isArray(payload.parts)) {
      payload.parts = studentPartsView(payload.parts, { isGraded });
    }
  }

  return res.status(200).json({
    task: payload,
    class: { id: cls.id, name: cls.name, course: cls.course },
    role: isOwner ? 'teacher' : 'student',
  });
}

async function handleCreate(req: VercelRequest, res: VercelResponse) {
  const user = await verifyAuth(req);
  if (!user) return res.status(401).json({ error: 'Not authenticated' });
  if (!canManageTasks(user)) {
    return res.status(403).json({ error: 'Teacher access is required.' });
  }

  const supabase = getSupabase();
  const {
    class_id, course, title, instructions, question, questions, parts, task_type, total_marks, due_date,
    outcomes, criteria, criteria_text, notes, publish, typed_response_only,
    hide_criteria_from_students, completion_only,
    subject_type, marking_guideline, worked_solution, lesson_builder, attachments, time_limit_minutes,
    allow_student_attachments, feedback_guidance, criteria_generation, syllabus_ref,
  } = req.body || {};

  if (!class_id) return res.status(400).json({ error: 'class_id is required — tasks must belong to a class.' });

  const { data: cls } = await supabase.from('classes').select('id, teacher_id').eq('id', class_id).maybeSingle();
  if (!cls) return res.status(404).json({ error: 'Class not found.' });
  if (cls.teacher_id !== user.id) return res.status(403).json({ error: 'You can only add tasks to your own classes.' });

  const taskMode = resolveTaskMode(req.body);
  const subjectType = subject_type === 'maths' ? 'maths' : 'essay';
  const cleanedTitle = typeof title === 'string' ? title.trim() : '';
  if (!cleanedTitle) {
    return res.status(400).json({ error: 'Task title is required.' });
  }

  // Multi-question assessments share the tasks.questions jsonb column; which
  // validator runs is decided by task_mode. Exams (marked_task) get the
  // pre-grading-private criteria + hidden-answer-key variant
  // (lib/exam-questions); take-home assessments (feedback_task) get the
  // feedback variant (lib/feedback-questions), where question criteria guide
  // AI feedback. Both are essay-subject only. The restriction lives here, not
  // in the schema, so widening it later is a validation change.
  let examQuestions: ExamQuestion[] | null = null;
  let feedbackQuestions: FeedbackQuestion[] | null = null;
  let questionsTotalMarks: number | null = null;
  if (questions !== undefined && questions !== null) {
    if (subjectType !== 'essay') {
      return res.status(400).json({ error: 'Multiple questions are only available on written tasks.' });
    }
    if (taskMode === 'marked_task') {
      const v = validateExamQuestions(questions);
      if ('error' in v) return res.status(400).json({ error: v.error });
      examQuestions = v.questions;
      questionsTotalMarks = v.totalMarks;
    } else if (taskMode === 'feedback_task') {
      const v = validateFeedbackQuestions(questions);
      if ('error' in v) return res.status(400).json({ error: v.error });
      feedbackQuestions = v.questions;
      questionsTotalMarks = v.totalMarks;
    } else {
      return res.status(400).json({ error: 'Multiple questions are only available on an assessment or in-class exam.' });
    }
  }
  let storedQuestions: Array<ExamQuestion | FeedbackQuestion> | null =
    examQuestions ?? feedbackQuestions;
  const questionCriteriaWarnings: string[] = [];

  // Multi-part maths (take-home feedback): a maths feedback_task may carry an
  // ordered `parts` array (sub-questions (a)(b)(c) of one question) instead of a
  // flat scalar question. tasks.question holds the shared stem (optional here).
  let mathsParts: MathsPart[] | null = null;
  let mathsPartsTotal: number | null = null;
  if (parts !== undefined && parts !== null) {
    if (subjectType !== 'maths' || taskMode !== 'feedback_task') {
      return res.status(400).json({ error: 'Multi-part questions are only available on a take-home maths task.' });
    }
    const v = validateMathsParts(parts);
    if ('error' in v) return res.status(400).json({ error: v.error });
    mathsParts = v.parts;
    mathsPartsTotal = v.totalMarks;
  }

  const expectedSyllabus = expectedCourseSyllabus(outcomes || [], course);
  if ('error' in expectedSyllabus) {
    return res.status(expectedSyllabus.status).json({
      error: expectedSyllabus.error,
      code: expectedSyllabus.code,
    });
  }
  const outcomeValidation = await validateTaskOutcomesForSave(outcomes || [], {
    expectedCourse: course || null,
    expectedSyllabusId: expectedSyllabus.expectedSyllabusId,
    syllabusRef: syllabus_ref,
  });
  if (!outcomeValidation.ok) {
    return res.status(outcomeValidation.status).json({
      error: outcomeValidation.error,
      code: outcomeValidation.code,
      issues: outcomeValidation.issues,
    });
  }
  if (feedbackQuestions) {
    const enriched = await enrichWrittenQuestionCriteria(
      feedbackQuestions,
      outcomeValidation.outcomes,
    );
    if ('error' in enriched) {
      return res.status(400).json({ error: enriched.error, code: 'INVALID_QUESTION_CRITERIA' });
    }
    feedbackQuestions = enriched.questions;
    questionCriteriaWarnings.push(...enriched.warnings);
    storedQuestions = feedbackQuestions;
  }
  if (examQuestions) {
    const mapped = validateExamQuestionOutcomeMappings(
      examQuestions,
      outcomeValidation.outcomes,
    );
    if ('error' in mapped) {
      return res.status(400).json({ error: mapped.error, code: 'INVALID_QUESTION_OUTCOMES' });
    }
    const enriched = await enrichWrittenQuestionCriteria(
      mapped.questions,
      outcomeValidation.outcomes,
    );
    if ('error' in enriched) {
      return res.status(400).json({ error: enriched.error, code: 'INVALID_QUESTION_CRITERIA' });
    }
    examQuestions = enriched.questions;
    questionCriteriaWarnings.push(...enriched.warnings);
    storedQuestions = examQuestions;
  }
  if (mathsParts) {
    const mapped = validateMathsPartOutcomeMappings(mathsParts, outcomeValidation.outcomes);
    if ('error' in mapped) {
      return res.status(400).json({ error: mapped.error, code: 'INVALID_PART_OUTCOMES' });
    }
    mathsParts = mapped.parts;
  }

  // Structured guidance replaces the ambiguous notes blob. A legacy client can
  // still send notes; it is normalised into one task-wide advisory item.
  const guidanceValidation = validateFeedbackGuidance(
    feedback_guidance !== undefined ? feedback_guidance : (notes || null),
  );
  if (!guidanceValidation.ok) {
    return res.status(400).json({
      error: guidanceValidation.errors.slice(0, 3).join(' ') || 'Feedback guidance is invalid.',
      code: 'INVALID_FEEDBACK_GUIDANCE',
    });
  }
  const guidanceScopeError = validateGuidanceScopes(
    guidanceValidation.value,
    storedQuestions,
    mathsParts,
  );
  if (guidanceScopeError) {
    return res.status(400).json({ error: guidanceScopeError, code: 'INVALID_GUIDANCE_SCOPE' });
  }

  // Single-question tasks still require a scalar question; multi-question
  // assessments/exams and multi-part maths carry their content in their arrays
  // (the stem is optional once parts/questions exist).
  if (!storedQuestions && !mathsParts && (!question || !String(question).trim())) {
    return res.status(400).json({ error: 'Task question is required.' });
  }
  const hasCriteria = !!(criteria_text && String(criteria_text).trim());
  const hasMarkingGuideline = !!(marking_guideline && String(marking_guideline).trim());
  // Maths assessment tasks need a marking guideline; single-question essay
  // assessment tasks need task-level marking criteria. Multi-question take-home
  // assessments carry criteria PER QUESTION (each optional), so the task-level
  // requirement doesn't apply. Quick tasks of either kind may skip.
  if (subjectType === 'essay' && taskMode === 'feedback_task' && !feedbackQuestions && !hasCriteria) {
    return res.status(400).json({ error: 'Assessment tasks need marking criteria. Either add criteria or switch to a quick task.' });
  }
  // Maths marking guidelines are OPTIONAL. They sharpen the per-line
  // diagnostic by enabling step_gap detection, but the system still produces
  // useful feedback without one — especially at Stage 4/5 where teachers
  // rarely have a formal HSC-style guideline for in-class work.

  // AI-parse the rubric synchronously so the renderer never has to. Returns
  // null on any failure — the renderer falls back to the client-side regex
  // parser in that case.
  const suppliedTotalMarks = total_marks === undefined || total_marks === null || total_marks === ''
    ? null
    : Number(total_marks);
  if (
    suppliedTotalMarks !== null
    && (!Number.isFinite(suppliedTotalMarks) || suppliedTotalMarks <= 0 || suppliedTotalMarks > 1000)
  ) {
    return res.status(400).json({ error: 'Total marks must be between 1 and 1000.' });
  }
  const resolvedTotalMarks = questionsTotalMarks != null ? questionsTotalMarks
    : (mathsParts && mathsPartsTotal != null ? mathsPartsTotal : suppliedTotalMarks);
  const criteriaAuthoring = hasCriteria
    ? await resolveCriteriaAuthoring({
        criteriaText: criteria_text,
        criteriaGeneration: criteria_generation,
        question,
        totalMarks: resolvedTotalMarks,
        outcomes: outcomeValidation.outcomes,
      })
    : {
        structured: null,
        generation: null,
        generationMeta: null,
        warning: null,
      };
  const criteriaMismatch = rubricTotalMismatch(criteriaAuthoring.structured, resolvedTotalMarks);
  if (criteriaMismatch) return res.status(400).json({ error: criteriaMismatch, code: 'RUBRIC_TOTAL_MISMATCH' });

  // completion_only is only meaningful for quick_task. Client may send it
  // explicitly, but we derive a sensible default: quick_task + no criteria
  // → completion-only marking.
  let resolvedCompletionOnly = false;
  if (taskMode === 'quick_task') {
    resolvedCompletionOnly = typeof completion_only === 'boolean' ? completion_only : !hasCriteria;
  }

  const { data, error } = await supabase.from('tasks').insert({
    class_id,
    teacher_id: user.id,
    course: course || null,
    title: cleanedTitle,
    instructions: instructions || null,
    question: storedQuestions ? null : (question || null),
    questions: storedQuestions,
    parts: mathsParts,
    task_type: task_type || null,
    task_mode: taskMode,
    total_marks: resolvedTotalMarks,
    due_date: due_date || null,
    outcomes: outcomeValidation.outcomes,
    syllabus_ref: outcomeValidation.syllabusRef,
    criteria: criteria || [],
    criteria_text: criteria_text || null,
    criteria_structured: criteriaAuthoring.structured,
    criteria_generation: criteriaAuthoring.generation,
    criteria_generation_meta: criteriaAuthoring.generationMeta,
    notes: notes || null,
    feedback_guidance: guidanceValidation.value,
    task_version: 1,
    published_at: publish ? new Date().toISOString() : null,
    typed_response_only: typeof typed_response_only === 'boolean' ? typed_response_only : true,
    hide_criteria_from_students: typeof hide_criteria_from_students === 'boolean' ? hide_criteria_from_students : false,
    completion_only: resolvedCompletionOnly,
    subject_type: subjectType,
    marking_guideline: subjectType === 'maths' ? (marking_guideline || null) : null,
    // Hidden correctness anchor for Pass B. Maths-only; stripped for students.
    worked_solution: subjectType === 'maths' ? (worked_solution || null) : null,
    // Lesson Builder is offered for quick tasks only — assessments (feedback_task,
    // marked_task) must stay standardised. Coerce off for anything else so the
    // API enforces what the UI already restricts (no DB safety net otherwise).
    lesson_builder: taskMode === 'quick_task' ? !!lesson_builder : false,
    teacher_attachments: Array.isArray(attachments) ? attachments.slice(0, 5) : [],
    time_limit_minutes: (Number.isFinite(Number(time_limit_minutes)) && Number(time_limit_minutes) > 0)
      ? Math.round(Number(time_limit_minutes)) : null,
    allow_student_attachments: !!allow_student_attachments,
  }).select('*').single();

  if (error) return res.status(500).json({ error: error.message });
  // Canvas assignment creation is deliberately opt-in. Publishing a formative
  // ProofReady task must not silently add a column to the teacher's markbook.
  return res.status(200).json({
    task: data,
    authoring_warnings: [
      ...outcomeValidation.issues
        .filter((item) => item.severity === 'warning')
        .map((item) => item.message),
      ...outcomeValidation.warnings,
      ...guidanceValidation.warnings,
      ...questionCriteriaWarnings,
      ...(criteriaAuthoring.warning ? [criteriaAuthoring.warning] : []),
    ],
  });
}

async function handleUpdate(req: VercelRequest, res: VercelResponse) {
  const user = await verifyAuth(req);
  if (!user) return res.status(401).json({ error: 'Not authenticated' });
  if (!canManageTasks(user)) {
    return res.status(403).json({ error: 'Teacher access is required.' });
  }

  const requestBody = req.body || {};
  const {
    id, course, title, instructions, question, questions, parts, task_type, total_marks, due_date,
    outcomes, criteria, criteria_text, notes, publish, typed_response_only,
    hide_criteria_from_students,
    task_mode: incomingTaskMode, completion_only,
    subject_type, marking_guideline, worked_solution, lesson_builder, attachments, time_limit_minutes,
    allow_student_attachments, feedback_guidance, criteria_generation,
    expected_task_version, task_version: requestTaskVersion,
    syllabus_ref,
  } = requestBody;
  if (!id) return res.status(400).json({ error: 'Task id is required.' });

  const supabase = getSupabase();
  const { data: existing } = await supabase
    .from('tasks').select('*, classes(teacher_id)').eq('id', id).maybeSingle();
  if (!existing) return res.status(404).json({ error: 'Task not found.' });
  const teacherId = (existing.classes as any)?.teacher_id;
  if (teacherId !== user.id) return res.status(403).json({ error: 'You can only update your own tasks.' });

  // A task is "started" once any student has begun working on it — a submission
  // OR an in-progress autosaved draft. Teachers may still edit it, but they must
  // explicitly acknowledge the risk to existing student work before the update
  // is accepted. Fail closed if either count cannot be read so a transient error
  // cannot bypass that confirmation.
  const [subRes, autoRes] = await Promise.all([
    supabase.from('submissions').select('id', { count: 'exact', head: true }).eq('task_id', id),
    supabase.from('draft_autosaves').select('task_id', { count: 'exact', head: true }).eq('task_id', id),
  ]);
  const started = !!subRes.error || !!autoRes.error
    || (subRes.count || 0) > 0 || (autoRes.count || 0) > 0;

  const suppliedTotalMarks = total_marks === undefined
    ? undefined
    : (total_marks === null || total_marks === '' ? null : Number(total_marks));
  if (
    suppliedTotalMarks !== undefined
    && suppliedTotalMarks !== null
    && (!Number.isFinite(suppliedTotalMarks) || suppliedTotalMarks <= 0 || suppliedTotalMarks > 1000)
  ) {
    return res.status(400).json({ error: 'Total marks must be between 1 and 1000.' });
  }

  const sent = (key: string) => Object.prototype.hasOwnProperty.call(requestBody, key);
  const nullableText = (value: unknown): string | null =>
    typeof value === 'string' && value.trim() ? value.trim() : null;
  const patch: any = {
    course: sent('course') ? nullableText(course) : undefined,
    title: sent('title') ? nullableText(title) : undefined,
    instructions: sent('instructions') ? nullableText(instructions) : undefined,
    question: sent('question') ? nullableText(question) : undefined,
    task_type: sent('task_type') ? nullableText(task_type) : undefined,
    total_marks: suppliedTotalMarks,
    due_date: sent('due_date') ? nullableText(due_date) : undefined,
    criteria: sent('criteria') ? (Array.isArray(criteria) ? criteria : []) : undefined,
    criteria_text: sent('criteria_text') ? nullableText(criteria_text) : undefined,
    notes: sent('notes') ? nullableText(notes) : undefined,
    typed_response_only: typeof typed_response_only === 'boolean' ? typed_response_only : undefined,
    hide_criteria_from_students: typeof hide_criteria_from_students === 'boolean' ? hide_criteria_from_students : undefined,
    subject_type: subject_type === 'essay' || subject_type === 'maths' ? subject_type : undefined,
    marking_guideline: sent('marking_guideline') ? nullableText(marking_guideline) : undefined,
    worked_solution: sent('worked_solution') ? nullableText(worked_solution) : undefined,
    lesson_builder: typeof lesson_builder === 'boolean' ? lesson_builder : undefined,
    teacher_attachments: Array.isArray(attachments) ? attachments.slice(0, 5) : undefined,
    time_limit_minutes: time_limit_minutes === undefined ? undefined
      : ((Number.isFinite(Number(time_limit_minutes)) && Number(time_limit_minutes) > 0) ? Math.round(Number(time_limit_minutes)) : null),
    allow_student_attachments: typeof allow_student_attachments === 'boolean' ? allow_student_attachments : undefined,
  };
  Object.keys(patch).forEach(k => patch[k] === undefined && delete patch[k]);
  const effectiveTitle = Object.prototype.hasOwnProperty.call(patch, 'title')
    ? patch.title
    : (existing as any).title;
  if (typeof effectiveTitle !== 'string' || !effectiveTitle.trim()) {
    return res.status(400).json({ error: 'Task title is required.' });
  }

  // The subject/mode the task will have AFTER this update — used by the guards
  // below, which mirror the create-path restrictions (parts ⇒ maths take-home;
  // questions ⇒ essay).
  const effectiveSubject: string = (subject_type === 'essay' || subject_type === 'maths')
    ? subject_type : ((existing as any).subject_type || 'essay');
  const effectiveMode: TaskMode = typeof incomingTaskMode === 'string'
    ? resolveTaskMode(req.body) : (existing.task_mode as TaskMode);
  const authoringWarnings: string[] = [];
  let effectiveOutcomes: TaskOutcome[] = Array.isArray((existing as any).outcomes)
    ? (existing as any).outcomes
    : [];
  if (outcomes !== undefined || course !== undefined || syllabus_ref !== undefined) {
    const requestedOutcomes = outcomes !== undefined
      ? outcomes
      : (existing as any).outcomes;
    const requestedCourse = course !== undefined
      ? course
      : (existing as any).course;
    const expectedSyllabus = expectedCourseSyllabus(
      requestedOutcomes,
      requestedCourse,
    );
    if ('error' in expectedSyllabus) {
      return res.status(expectedSyllabus.status).json({
        error: expectedSyllabus.error,
        code: expectedSyllabus.code,
      });
    }
    const outcomeValidation = await validateTaskOutcomesForSave(
      requestedOutcomes,
      {
        expectedCourse: requestedCourse,
        expectedSyllabusId: expectedSyllabus.expectedSyllabusId,
        syllabusRef: syllabus_ref !== undefined
          ? syllabus_ref
          : (existing as any).syllabus_ref,
      },
    );
    if (!outcomeValidation.ok) {
      return res.status(outcomeValidation.status).json({
        error: outcomeValidation.error,
        code: outcomeValidation.code,
        issues: outcomeValidation.issues,
      });
    }
    effectiveOutcomes = outcomeValidation.outcomes;
    patch.outcomes = outcomeValidation.outcomes;
    patch.syllabus_ref = outcomeValidation.syllabusRef;
    authoringWarnings.push(
      ...outcomeValidation.issues
        .filter((item) => item.severity === 'warning')
        .map((item) => item.message),
      ...outcomeValidation.warnings,
    );
  }

  // Flipping subject_type to maths while the task carries (or is being given)
  // essay `questions` would leave an inconsistent hybrid — reject, matching the
  // create-path rule that multi-question is essay-only.
  if (patch.subject_type === 'maths') {
    const willHaveQuestions = questions !== undefined
      ? questions !== null
      : (Array.isArray((existing as any).questions) && (existing as any).questions.length > 0);
    if (willHaveQuestions) {
      return res.status(400).json({ error: 'Multiple questions are only available on written tasks. Remove the questions before switching to maths.' });
    }
  }

  // Multi-part maths: validate + set parts (and derive total_marks) when the
  // client sends them. null clears them back to a single-question task.
  // Same guard as the create path: parts only belong on a take-home maths task.
  if (parts !== undefined) {
    if (parts === null) {
      patch.parts = null;
    } else {
      if (effectiveSubject !== 'maths' || effectiveMode !== 'feedback_task') {
        return res.status(400).json({ error: 'Multi-part questions are only available on a take-home maths task.' });
      }
      const v = validateMathsParts(parts);
      if ('error' in v) return res.status(400).json({ error: v.error });
      const mapped = validateMathsPartOutcomeMappings(v.parts, effectiveOutcomes);
      if ('error' in mapped) {
        return res.status(400).json({ error: mapped.error, code: 'INVALID_PART_OUTCOMES' });
      }
      patch.parts = mapped.parts;
      if (v.totalMarks != null) patch.total_marks = v.totalMarks;
    }
  }
  if (
    outcomes !== undefined
    && parts === undefined
    && Array.isArray((existing as any).parts)
    && (existing as any).parts.length
  ) {
    const validated = validateMathsParts((existing as any).parts);
    if ('error' in validated) return res.status(400).json({ error: validated.error });
    const mapped = validateMathsPartOutcomeMappings(validated.parts, effectiveOutcomes);
    if ('error' in mapped) {
      return res.status(400).json({ error: mapped.error, code: 'INVALID_PART_OUTCOMES' });
    }
    patch.parts = mapped.parts;
    if (validated.totalMarks != null) patch.total_marks = validated.totalMarks;
  }

  // Allow the client to change task_mode directly. If it does, validate
  // that the post-update state is consistent (assessment requires criteria).
  const modeInBody = typeof incomingTaskMode === 'string';
  const criteriaInPatch = Object.prototype.hasOwnProperty.call(patch, 'criteria_text');
  const newMode = modeInBody ? resolveTaskMode(req.body) : (existing.task_mode as TaskMode);
  const effectiveCriteria = criteriaInPatch ? patch.criteria_text : (existing as any).criteria_text;
  const hasCriteriaNow = !!(effectiveCriteria && String(effectiveCriteria).trim());
  // Will the post-update task be multi-question? Multi-question take-home
  // assessments carry criteria per question, so the task-level criteria
  // requirement doesn't apply to them.
  const settingMultiQuestions = questions !== undefined
    ? questions !== null
    : (Array.isArray((existing as any).questions) && (existing as any).questions.length > 0);
  if (
    effectiveSubject === 'essay'
    && newMode === 'feedback_task'
    && !hasCriteriaNow
    && !settingMultiQuestions
  ) {
    return res.status(400).json({ error: 'Assessment tasks need marking criteria. Either add criteria or switch to a quick task.' });
  }
  if (modeInBody) patch.task_mode = newMode;

  // Lesson Builder stays a quick-task-only capability (assessments standardised).
  // Coerce off whenever the effective mode isn't quick_task — the API enforces
  // what the UI restricts, with no DB safety net.
  if (Object.prototype.hasOwnProperty.call(patch, 'lesson_builder') && newMode !== 'quick_task') {
    patch.lesson_builder = false;
  }

  // Multi-question assessments share the tasks.questions column. `questions`
  // present (non-null) → validate by mode (exam vs take-home feedback), store
  // the array, drop the scalar question, recompute total_marks. Multi-question
  // is essay only.
  //
  // Question ids anchor existing answers. The confirmation below makes the risk
  // explicit, but the teacher retains authority to change the question set.
  if (questions !== undefined) {
    const effSubject = (subject_type === 'essay' || subject_type === 'maths')
      ? subject_type : ((existing as any).subject_type || 'essay');

    if (questions === null) {
      patch.questions = null;
    } else {
      if (effSubject !== 'essay') {
        return res.status(400).json({ error: 'Multiple questions are only available on written tasks.' });
      }
      let validated: { error: string } | { questions: any[]; totalMarks: number };
      if (newMode === 'marked_task') {
        validated = validateExamQuestions(questions);
      } else if (newMode === 'feedback_task') {
        validated = validateFeedbackQuestions(questions);
      } else {
        return res.status(400).json({ error: 'Multiple questions are only available on an assessment or in-class exam.' });
      }
      if ('error' in validated) return res.status(400).json({ error: validated.error });
      if (newMode === 'feedback_task') {
        const enriched = await enrichWrittenQuestionCriteria(
          validated.questions as FeedbackQuestion[],
          effectiveOutcomes,
        );
        if ('error' in enriched) {
          return res.status(400).json({ error: enriched.error, code: 'INVALID_QUESTION_CRITERIA' });
        }
        patch.questions = enriched.questions;
        authoringWarnings.push(...enriched.warnings);
      } else {
        const mapped = validateExamQuestionOutcomeMappings(
          validated.questions as ExamQuestion[],
          effectiveOutcomes,
        );
        if ('error' in mapped) {
          return res.status(400).json({ error: mapped.error, code: 'INVALID_QUESTION_OUTCOMES' });
        }
        const enriched = await enrichWrittenQuestionCriteria(
          mapped.questions,
          effectiveOutcomes,
        );
        if ('error' in enriched) {
          return res.status(400).json({ error: enriched.error, code: 'INVALID_QUESTION_CRITERIA' });
        }
        patch.questions = enriched.questions;
        authoringWarnings.push(...enriched.warnings);
      }
      patch.question = null;
      patch.total_marks = validated.totalMarks;
    }
  }
  if (
    outcomes !== undefined
    && questions === undefined
    && newMode === 'feedback_task'
    && Array.isArray((existing as any).questions)
    && (existing as any).questions.length
  ) {
    const validated = validateFeedbackQuestions((existing as any).questions);
    if ('error' in validated) return res.status(400).json({ error: validated.error });
    const enriched = await enrichWrittenQuestionCriteria(validated.questions, effectiveOutcomes);
    if ('error' in enriched) {
      return res.status(400).json({ error: enriched.error, code: 'INVALID_QUESTION_CRITERIA' });
    }
    patch.questions = enriched.questions;
    authoringWarnings.push(...enriched.warnings);
    patch.total_marks = validated.totalMarks;
  }
  if (
    outcomes !== undefined
    && questions === undefined
    && newMode === 'marked_task'
    && Array.isArray((existing as any).questions)
    && (existing as any).questions.length
  ) {
    const validated = validateExamQuestions((existing as any).questions);
    if ('error' in validated) return res.status(400).json({ error: validated.error });
    const mapped = validateExamQuestionOutcomeMappings(validated.questions, effectiveOutcomes);
    if ('error' in mapped) {
      return res.status(400).json({ error: mapped.error, code: 'INVALID_QUESTION_OUTCOMES' });
    }
    const enriched = await enrichWrittenQuestionCriteria(mapped.questions, effectiveOutcomes);
    if ('error' in enriched) {
      return res.status(400).json({ error: enriched.error, code: 'INVALID_QUESTION_CRITERIA' });
    }
    patch.questions = enriched.questions;
    authoringWarnings.push(...enriched.warnings);
    patch.total_marks = validated.totalMarks;
  }

  const effectiveQuestions = Object.prototype.hasOwnProperty.call(patch, 'questions')
    ? patch.questions
    : (existing as any).questions;
  const effectiveParts = Object.prototype.hasOwnProperty.call(patch, 'parts')
    ? patch.parts
    : (existing as any).parts;
  const effectiveScalarQuestion = Object.prototype.hasOwnProperty.call(patch, 'question')
    ? patch.question
    : (existing as any).question;
  if (
    !(Array.isArray(effectiveQuestions) && effectiveQuestions.length)
    && !(Array.isArray(effectiveParts) && effectiveParts.length)
    && !(typeof effectiveScalarQuestion === 'string' && effectiveScalarQuestion.trim())
  ) {
    return res.status(400).json({ error: 'Task question is required.' });
  }
  if (
    feedback_guidance !== undefined
    || notes !== undefined
    || questions !== undefined
    || parts !== undefined
  ) {
    const guidanceValidation = validateFeedbackGuidance(
      feedback_guidance !== undefined
        ? feedback_guidance
        : notes !== undefined
          ? (notes || null)
          : ((existing as any).feedback_guidance ?? (existing as any).notes ?? null),
    );
    if (!guidanceValidation.ok) {
      return res.status(400).json({
        error: guidanceValidation.errors.slice(0, 3).join(' ') || 'Feedback guidance is invalid.',
        code: 'INVALID_FEEDBACK_GUIDANCE',
      });
    }
    const guidanceScopeError = validateGuidanceScopes(
      guidanceValidation.value,
      effectiveQuestions,
      effectiveParts,
    );
    if (guidanceScopeError) {
      return res.status(400).json({ error: guidanceScopeError, code: 'INVALID_GUIDANCE_SCOPE' });
    }
    if (feedback_guidance !== undefined || notes !== undefined) {
      patch.feedback_guidance = guidanceValidation.value;
    }
    authoringWarnings.push(...guidanceValidation.warnings);
  }

  // completion_only: derive defensively from the new mode + criteria. Only
  // quick_task without criteria gets completion-only by default; everything
  // else gets it off so stale flags don't surface in the marking UI.
  if (modeInBody || criteriaInPatch || typeof completion_only === 'boolean') {
    if (newMode !== 'quick_task') {
      patch.completion_only = false;
    } else {
      patch.completion_only = typeof completion_only === 'boolean'
        ? completion_only
        : !hasCriteriaNow;
    }
  }

  if (typeof publish === 'boolean') {
    patch.published_at = publish ? (existing.published_at || new Date().toISOString()) : null;
  }

  // Canonical editors send a complete task payload. Discard fields whose
  // normalised value is already stored so a no-op save neither asks for a
  // student-activity confirmation nor creates a misleading new task version.
  for (const key of Object.keys(patch)) {
    if (sameStoredValue(patch[key], (existing as any)[key])) delete patch[key];
  }

  if (Object.keys(patch).length === 0) {
    const { classes: _ownership, ...unchangedTask } = existing as any;
    return res.status(200).json({
      ok: true,
      unchanged: true,
      task: unchangedTask,
      canvas_sync: null,
      authoring_warnings: authoringWarnings,
    });
  }

  const contentEdit = Object.keys(patch).some((key) => TASK_CONTENT_COLUMNS.has(key));
  const expectedVersionWasSent =
    Object.prototype.hasOwnProperty.call(requestBody, 'expected_task_version')
    || Object.prototype.hasOwnProperty.call(requestBody, 'task_version');
  const expectedVersionInput = expected_task_version ?? requestTaskVersion;
  const expectedVersion = normaliseExpectedTaskVersion(expectedVersionInput);
  const storedTaskVersion = normaliseExpectedTaskVersion((existing as any).task_version) || 1;
  if (contentEdit && expectedVersionWasSent && expectedVersion === null) {
    return res.status(400).json({
      error: 'expected_task_version must be a positive integer.',
      code: 'INVALID_TASK_VERSION',
    });
  }
  if (taskEditHasVersionConflict(contentEdit, expectedVersionInput, storedTaskVersion)) {
    return res.status(409).json({
      error: 'This task was updated elsewhere. Reload it before saving your changes.',
      code: 'TASK_EDIT_CONFLICT',
      expected_task_version: expectedVersion,
      current_task_version: storedTaskVersion,
    });
  }
  // Legacy clients may omit the expected version. The version read above still
  // protects against a concurrent update that lands during this request; the
  // canonical editor sends expected_task_version and also detects a stale page.
  const guardedTaskVersion = expectedVersion || storedTaskVersion;

  // Saving through the editor requires an explicit confirmation once student
  // work exists. Keep this server-side as well as in the UI so a stale page
  // cannot miss a student who started after the task was loaded.
  if (started && contentEdit && requestBody.confirm_student_activity !== true) {
    return res.status(409).json({
      error: 'Students have already started or submitted work for this task. Confirm that you still want to save these changes.',
      code: 'TASK_HAS_STUDENT_ACTIVITY',
      activity: {
        submission_count: subRes.error ? null : (subRes.count || 0),
        autosave_count: autoRes.error ? null : (autoRes.count || 0),
      },
    });
  }

  // Criteria structure is tied to the editable text, question, outcomes and
  // total marks. Re-resolve it when any of those changes. Unchanged generated
  // criteria reuse their locally validated generation payload and avoid a
  // second model call; manual or edited criteria use the faithful parser.
  const criteriaContextChanged = [
    'criteria_text',
    'question',
    'questions',
    'total_marks',
    'outcomes',
  ].some((key) => Object.prototype.hasOwnProperty.call(patch, key));
  if (criteriaContextChanged) {
    const finalCriteriaText = Object.prototype.hasOwnProperty.call(patch, 'criteria_text')
      ? patch.criteria_text
      : (existing as any).criteria_text;
    const finalQuestion = Object.prototype.hasOwnProperty.call(patch, 'question')
      ? patch.question
      : (existing as any).question;
    const finalTotalMarks = Object.prototype.hasOwnProperty.call(patch, 'total_marks')
      ? patch.total_marks
      : (existing as any).total_marks;
    const criteriaAuthoring = finalCriteriaText
      ? await resolveCriteriaAuthoring({
          criteriaText: finalCriteriaText,
          criteriaGeneration: criteria_generation,
          question: finalQuestion,
          totalMarks: finalTotalMarks,
          outcomes: effectiveOutcomes,
        })
      : {
          structured: null,
          generation: null,
          generationMeta: null,
          warning: null,
        };
    patch.criteria_structured = criteriaAuthoring.structured;
    patch.criteria_generation = criteriaAuthoring.generation;
    patch.criteria_generation_meta = criteriaAuthoring.generationMeta;
    if (criteriaAuthoring.warning) authoringWarnings.push(criteriaAuthoring.warning);
    const criteriaMismatch = rubricTotalMismatch(patch.criteria_structured, finalTotalMarks);
    if (criteriaMismatch) {
      return res.status(400).json({ error: criteriaMismatch, code: 'RUBRIC_TOTAL_MISMATCH' });
    }
  }

  if (contentEdit) {
    patch.task_version = storedTaskVersion + 1;
    // Cached class synthesis describes a specific task/rubric version.
    patch.class_feedback = null;
    patch.class_feedback_count = null;
    patch.class_feedback_generated_at = null;
    patch.class_feedback_task_version = null;
  }

  let updateQuery = supabase.from('tasks').update(patch).eq('id', id);
  if (contentEdit) updateQuery = updateQuery.eq('task_version', guardedTaskVersion);
  const { data: updated, error } = await updateQuery.select('*').maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!updated) {
    if (!contentEdit) return res.status(404).json({ error: 'Task not found.' });
    const { data: latest } = await supabase
      .from('tasks')
      .select('task_version')
      .eq('id', id)
      .maybeSingle();
    return res.status(409).json({
      error: 'This task was updated elsewhere. Reload it before saving your changes.',
      code: 'TASK_EDIT_CONFLICT',
      expected_task_version: guardedTaskVersion,
      current_task_version:
        normaliseExpectedTaskVersion((latest as any)?.task_version) || null,
    });
  }
  let canvasSync = null;
  // Once a teacher has explicitly created the Canvas assignment, keep its
  // title, marks and due date current. Unsynced tasks remain ProofReady-only.
  if (updated?.published_at && updated.lti_line_item_url) {
    try {
      canvasSync = await syncTaskToCanvas(id);
    } catch (err) {
      captureError(err, { stage: 'canvas-task-update', task_id: id });
      canvasSync = { synced: false, reason: 'Canvas assignment sync failed' };
    }
  }
  return res.status(200).json({
    ok: true,
    task: updated,
    canvas_sync: canvasSync,
    authoring_warnings: authoringWarnings,
  });
}

async function handleDelete(req: VercelRequest, res: VercelResponse) {
  const user = await verifyAuth(req);
  if (!user) return res.status(401).json({ error: 'Not authenticated' });
  if (!canManageTasks(user)) {
    return res.status(403).json({ error: 'Teacher access is required.' });
  }
  const id = String(req.body?.id || '').trim();
  if (!id) return res.status(400).json({ error: 'Task id is required.' });

  const supabase = getSupabase();
  const { data: existing } = await supabase
    .from('tasks').select('id, lti_line_item_url, classes(teacher_id)').eq('id', id).maybeSingle();
  if (!existing) return res.status(404).json({ error: 'Task not found.' });
  const teacherId = (existing.classes as any)?.teacher_id;
  if (teacherId !== user.id) return res.status(403).json({ error: 'You can only delete your own tasks.' });

  // Collect the students whose work is about to be cascade-deleted BEFORE the
  // delete — their cached longitudinal profile describes submissions that will
  // no longer exist, so it must be flagged stale afterwards.
  const { data: subRows, error: subReadErr } = await supabase
    .from('submissions').select('student_id').eq('task_id', id);
  if (subReadErr) {
    captureError(subReadErr, { stage: 'task-delete-submitters-read', task_id: id });
  }
  const affectedStudents = [...new Set((subRows || []).map((s) => s.student_id).filter(Boolean))] as string[];

  // Delete the task only — submissions (and autosaves) go via FK cascade, so
  // either the whole delete succeeds or nothing is touched. (The old explicit
  // submissions-delete could destroy student work and then leave the task
  // behind if the task delete failed.)
  const { error } = await supabase.from('tasks').delete().eq('id', id);
  if (error) return res.status(500).json({ error: error.message });

  // Mark affected students' profile syntheses stale (kept, not deleted) so the
  // read path regenerates them without the deleted work. Best-effort.
  if (affectedStudents.length > 0) {
    const { error: staleErr } = await supabase
      .from('student_profile_synthesis')
      .update({ stale: true })
      .in('student_id', affectedStudents);
    if (staleErr) captureError(staleErr, { stage: 'task-delete-profile-stale', task_id: id });
  }

  return res.status(200).json({
    ok: true,
    // ProofReady deliberately does not delete LMS-side data without an
    // explicit Canvas deletion policy. Let the UI tell the teacher what remains.
    canvas_assignment_retained: !!(existing as any).lti_line_item_url,
  });
}
