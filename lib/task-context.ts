import { createHash } from 'node:crypto';

/**
 * Immutable context captured with every class-task submission.
 *
 * Tasks are intentionally editable after students begin. A submission therefore
 * needs to retain the exact question/rubric/outcome/guidance state used for its
 * feedback and later marking rather than silently following the live task row.
 */
export interface TaskContextSnapshot {
  schema_version: 1;
  task_version: number;
  captured_at: string;
  title: string | null;
  instructions: string | null;
  question: string | null;
  questions: unknown[] | null;
  parts: unknown[] | null;
  course: string | null;
  syllabus_ref: unknown | null;
  task_type: string | null;
  task_mode: string | null;
  subject_type: string | null;
  completion_only: boolean | null;
  total_marks: number | null;
  due_date: string | null;
  time_limit_minutes: number | null;
  outcomes: unknown[];
  criteria: unknown[];
  criteria_text: string | null;
  criteria_structured: unknown | null;
  hide_criteria_from_students: boolean | null;
  marking_guideline: string | null;
  worked_solution: string | null;
  lesson_builder: boolean | null;
  teacher_attachments: Array<{
    name: string | null;
    content_type: string | null;
    size: number | null;
  }>;
  teacher_attachment_count: number;
  allow_student_attachments: boolean | null;
  feedback_guidance: unknown | null;
  context_hash: string;
}

function cleanText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function finiteNumber(value: unknown): number | null {
  if (
    value === null
    || value === undefined
    || value === ''
    || typeof value === 'boolean'
  ) {
    return null;
  }
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function optionalBoolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function attachmentMetadata(value: unknown): TaskContextSnapshot['teacher_attachments'] {
  if (!Array.isArray(value)) return [];
  return value.map((attachment) => {
    const record = attachment && typeof attachment === 'object'
      ? attachment as Record<string, unknown>
      : {};
    return {
      name: cleanText(record.name),
      content_type: cleanText(record.content_type),
      size: finiteNumber(record.size),
    };
  });
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, child]) => [key, stableValue(child)]),
    );
  }
  return value;
}

export function taskContextHash(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(stableValue(value)))
    .digest('hex');
}

export function buildTaskContextSnapshot(
  task: Record<string, any>,
  capturedAt = new Date(),
): TaskContextSnapshot {
  const teacherAttachments = attachmentMetadata(task.teacher_attachments);
  const content = {
    schema_version: 1 as const,
    task_version: Number.isInteger(Number(task.task_version)) && Number(task.task_version) > 0
      ? Number(task.task_version)
      : 1,
    title: cleanText(task.title),
    instructions: cleanText(task.instructions),
    question: cleanText(task.question),
    questions: Array.isArray(task.questions) ? task.questions : null,
    parts: Array.isArray(task.parts) ? task.parts : null,
    course: cleanText(task.course),
    syllabus_ref: task.syllabus_ref ?? null,
    task_type: cleanText(task.task_type),
    task_mode: cleanText(task.task_mode),
    subject_type: cleanText(task.subject_type),
    completion_only: typeof task.completion_only === 'boolean'
      ? task.completion_only
      : null,
    total_marks: finiteNumber(task.total_marks),
    due_date: cleanText(task.due_date),
    time_limit_minutes: finiteNumber(task.time_limit_minutes),
    outcomes: Array.isArray(task.outcomes) ? task.outcomes : [],
    criteria: Array.isArray(task.criteria) ? task.criteria : [],
    criteria_text: cleanText(task.criteria_text),
    criteria_structured: task.criteria_structured ?? null,
    hide_criteria_from_students: optionalBoolean(task.hide_criteria_from_students),
    marking_guideline: cleanText(task.marking_guideline),
    worked_solution: cleanText(task.worked_solution),
    lesson_builder: optionalBoolean(task.lesson_builder),
    teacher_attachments: teacherAttachments,
    teacher_attachment_count: teacherAttachments.length,
    allow_student_attachments: optionalBoolean(task.allow_student_attachments),
    feedback_guidance: task.feedback_guidance ?? null,
  };
  return {
    ...content,
    captured_at: capturedAt.toISOString(),
    // A capture timestamp describes the submission event, not the authored task
    // context. Keeping it outside the hash lets later drafts recognise that they
    // were generated against the same task version and differentiated question.
    context_hash: taskContextHash(content),
  };
}

/** Metadata safe to return to a student alongside their own feedback. */
export function taskContextPublicMeta(snapshot: unknown): {
  taskVersion: number;
} | null {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  const taskVersion = Number((snapshot as Record<string, unknown>).task_version);
  if (!Number.isInteger(taskVersion) || taskVersion < 1) return null;
  return {
    taskVersion,
  };
}

/**
 * Apply a stored snapshot to the current task for teacher marking. Identity,
 * ownership, publication and integration fields deliberately stay live.
 */
export function taskForSubmissionContext<T extends Record<string, any>>(
  liveTask: T,
  snapshot: unknown,
): T & { context_is_historical: boolean; live_task_version: number } {
  const context = snapshot && typeof snapshot === 'object'
    ? snapshot as Partial<TaskContextSnapshot>
    : null;
  const liveVersion = Number.isInteger(Number(liveTask.task_version))
    ? Number(liveTask.task_version)
    : 1;
  if (!context || context.schema_version !== 1) {
    return {
      ...liveTask,
      context_is_historical: false,
      live_task_version: liveVersion,
    };
  }
  const contextVersion = Number.isInteger(Number(context.task_version))
    ? Number(context.task_version)
    : 1;
  const capturedValue = <K extends keyof TaskContextSnapshot>(
    key: K,
    fallback: unknown,
  ): unknown => Object.prototype.hasOwnProperty.call(context, key)
    ? context[key]
    : fallback;
  return {
    ...liveTask,
    title: capturedValue('title', liveTask.title),
    instructions: capturedValue('instructions', liveTask.instructions),
    question: capturedValue('question', liveTask.question),
    questions: capturedValue('questions', liveTask.questions),
    parts: capturedValue('parts', liveTask.parts),
    course: capturedValue('course', liveTask.course),
    syllabus_ref: capturedValue('syllabus_ref', liveTask.syllabus_ref),
    task_type: capturedValue('task_type', liveTask.task_type),
    task_mode: capturedValue('task_mode', liveTask.task_mode),
    subject_type: capturedValue('subject_type', liveTask.subject_type),
    completion_only: capturedValue('completion_only', liveTask.completion_only),
    total_marks: capturedValue('total_marks', liveTask.total_marks),
    due_date: capturedValue('due_date', liveTask.due_date),
    time_limit_minutes: capturedValue('time_limit_minutes', liveTask.time_limit_minutes),
    outcomes: capturedValue('outcomes', liveTask.outcomes),
    criteria: capturedValue('criteria', liveTask.criteria),
    criteria_text: capturedValue('criteria_text', liveTask.criteria_text),
    criteria_structured: capturedValue('criteria_structured', liveTask.criteria_structured),
    hide_criteria_from_students: capturedValue(
      'hide_criteria_from_students',
      liveTask.hide_criteria_from_students,
    ),
    marking_guideline: capturedValue('marking_guideline', liveTask.marking_guideline),
    worked_solution: capturedValue('worked_solution', liveTask.worked_solution),
    lesson_builder: capturedValue('lesson_builder', liveTask.lesson_builder),
    teacher_attachments: capturedValue('teacher_attachments', liveTask.teacher_attachments),
    teacher_attachment_count: capturedValue(
      'teacher_attachment_count',
      Array.isArray(liveTask.teacher_attachments) ? liveTask.teacher_attachments.length : 0,
    ),
    allow_student_attachments: capturedValue(
      'allow_student_attachments',
      liveTask.allow_student_attachments,
    ),
    feedback_guidance: capturedValue('feedback_guidance', liveTask.feedback_guidance),
    task_version: contextVersion,
    context_is_historical: contextVersion !== liveVersion,
    live_task_version: liveVersion,
  };
}
