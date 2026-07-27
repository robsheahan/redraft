import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateExamCriterionMarks } from '../api/submission-grade.js';
import { enrichWrittenQuestionCriteria } from '../api/task.js';
import {
  studentTaskView,
  validateExamQuestions,
} from '../lib/exam-questions.js';
import type { GeneratedCriteriaCandidate } from '../lib/criteria-generation.js';
import {
  buildTaskContextSnapshot,
  taskForSubmissionContext,
} from '../lib/task-context.js';

const questionText = 'Identify one feature visible in the supplied source.';
const criteriaText =
  'Relevant source feature (1 mark)\n' +
  '- Identifies one feature that is visible in the supplied source.';
const generatedCandidate: GeneratedCriteriaCandidate = {
  schema_version: 1,
  rubric_kind: 'success_criteria',
  task_requirements: [{
    id: 'R1',
    text: questionText,
  }],
  criteria: [{
    id: 'C1',
    name: 'Relevant source feature',
    max_marks: 1,
    descriptors: ['Identifies one feature that is visible in the supplied source.'],
    task_requirement_references: ['R1'],
    outcome_references: [],
  }],
};

const validated = validateExamQuestions([{
  id: 'q1',
  type: 'text',
  text: `  ${questionText}  `,
  marks: 1,
  attachments: [],
  criteria_text: `  ${criteriaText}  `,
  criteria_structured: { poisoned_client_preview: true },
  criteria_generation: generatedCandidate,
  criteria_generation_meta: { source: 'untrusted-client' },
}]);
assert.equal('error' in validated, false);
if ('error' in validated) throw new Error(validated.error);
const validatedQuestion = validated.questions[0];
assert.equal(validatedQuestion.criteria_text, criteriaText);
assert.deepEqual(validatedQuestion.criteria_generation, generatedCandidate);
assert.deepEqual(
  validatedQuestion.criteria_generation_meta,
  { source: 'untrusted-client' },
);
assert.equal(
  Object.prototype.hasOwnProperty.call(validatedQuestion, 'criteria_structured'),
  false,
  'client-supplied structure must never cross the validation boundary',
);

let generatedFallbackCalls = 0;
const generated = await enrichWrittenQuestionCriteria(
  validated.questions,
  [],
  async () => {
    generatedFallbackCalls += 1;
    return null;
  },
);
assert.equal('error' in generated, false);
if ('error' in generated) throw new Error(generated.error);
assert.equal(generatedFallbackCalls, 0, 'a valid unchanged candidate must use the local fast path');
assert.deepEqual(generated.warnings, []);
assert.equal(generated.questions?.[0].criteria_structured != null, true);
assert.deepEqual(generated.questions?.[0].criteria_generation, generatedCandidate);
assert.deepEqual(generated.questions?.[0].criteria_generation_meta, {
  schema_version: 1,
  source: 'generated',
  rubric_kind: 'success_criteria',
  total_marks: 1,
});

const manualValidated = validateExamQuestions([{
  id: 'manual',
  type: 'text',
  text: 'Explain the relationship.',
  marks: 3,
  attachments: [],
  criteria_text: 'Analysis (3 marks)\n- Explains the relationship clearly.',
}]);
assert.equal('error' in manualValidated, false);
if ('error' in manualValidated) throw new Error(manualValidated.error);

const manualWarning = await enrichWrittenQuestionCriteria(
  manualValidated.questions,
  [],
  async () => null,
);
assert.equal('error' in manualWarning, false);
if ('error' in manualWarning) throw new Error(manualWarning.error);
assert.match(manualWarning.warnings[0], /Question 1: .*saved as text.*could not verify/i);
assert.equal(manualWarning.questions?.[0].criteria_structured, null);
assert.equal(manualWarning.questions?.[0].criteria_generation, undefined);
assert.equal(manualWarning.questions?.[0].criteria_generation_meta, undefined);

const manualParsed = await enrichWrittenQuestionCriteria(
  manualValidated.questions,
  [],
  async () => ({
    format: 'criterion',
    criteria: [{
      name: 'Analysis',
      range: '3',
      details: ['Explains the relationship clearly.'],
    }],
  }),
);
assert.equal('error' in manualParsed, false);
if ('error' in manualParsed) {
  throw new Error(manualParsed.error);
} else {
  assert.deepEqual(manualParsed.warnings, []);
  assert.equal(manualParsed.questions?.[0].criteria_structured != null, true);
}

const mismatchedParsed = await enrichWrittenQuestionCriteria(
  manualValidated.questions,
  [],
  async () => ({
    format: 'criterion',
    criteria: [{
      name: 'Analysis',
      range: '5',
      details: ['Explains the relationship clearly.'],
    }],
  }),
);
assert.equal('error' in mismatchedParsed, true);
if ('error' in mismatchedParsed) {
  assert.match(mismatchedParsed.error, /Question 1: .*total 5.*task total is 3/i);
}

const candidateWithOutcome: GeneratedCriteriaCandidate = {
  ...generatedCandidate,
  criteria: generatedCandidate.criteria.map((criterion) => ({
    ...criterion,
    outcome_references: ['custom:evidence'],
  })),
};
const remappedValidated = validateExamQuestions([{
  id: 'outcome-remap',
  type: 'text',
  text: questionText,
  marks: 1,
  attachments: [],
  outcome_ids: [],
  criteria_text: criteriaText,
  criteria_generation: candidateWithOutcome,
}]);
assert.equal('error' in remappedValidated, false);
if ('error' in remappedValidated) throw new Error(remappedValidated.error);
let remapParserCalls = 0;
const remapped = await enrichWrittenQuestionCriteria(
  remappedValidated.questions,
  [{
    id: 'custom:evidence',
    descriptor: 'Selects evidence relevant to the question.',
    source: 'teacher',
  }],
  async () => {
    remapParserCalls += 1;
    return null;
  },
);
assert.equal('error' in remapped, false);
if ('error' in remapped) throw new Error(remapped.error);
assert.equal(remapParserCalls, 1, 'an outcome remap must invalidate stale generated provenance');
assert.equal(remapped.questions?.[0].criteria_generation, undefined);
assert.match(remapped.warnings[0], /could not verify/i);

const oversized = validateExamQuestions([{
  id: 'oversized',
  type: 'text',
  text: 'Explain.',
  marks: 1,
  attachments: [],
  criteria_text: 'x'.repeat(5001),
}]);
assert.equal('error' in oversized, true);
if ('error' in oversized) assert.match(oversized.error, /criteria are too long/i);

const mcWithCriteria = validateExamQuestions([{
  id: 'mc',
  type: 'multiple_choice',
  text: 'Choose one.',
  marks: 1,
  attachments: [],
  options: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }],
  correct_option_id: 'a',
  criteria_text: 'Must not persist on an objective question.',
  criteria_structured: { must_not_persist: true },
  criteria_generation: generatedCandidate,
  criteria_generation_meta: { must_not_persist: true },
}]);
assert.equal('error' in mcWithCriteria, false);
if ('error' in mcWithCriteria) throw new Error(mcWithCriteria.error);
for (const field of [
  'criteria_text',
  'criteria_structured',
  'criteria_generation',
  'criteria_generation_meta',
]) {
  assert.equal(
    Object.prototype.hasOwnProperty.call(mcWithCriteria.questions[0], field),
    false,
    `${field} is text-question-only`,
  );
}

const teacherTask = {
  id: 'exam-task',
  task_mode: 'marked_task',
  task_version: 2,
  questions: generated.questions,
};
const preGradingStudent = studentTaskView(teacherTask, 'student-1');
assert.equal(preGradingStudent.questions?.[0].criteria_text, undefined);
assert.equal(preGradingStudent.questions?.[0].criteria_structured, undefined);
assert.equal(preGradingStudent.questions?.[0].criteria_generation, undefined);
assert.equal(preGradingStudent.questions?.[0].criteria_generation_meta, undefined);

const postGradingStudent = studentTaskView(
  teacherTask,
  'student-1',
  { revealAnswerKey: true },
);
assert.equal(postGradingStudent.questions?.[0].criteria_text, criteriaText);
assert.equal(postGradingStudent.questions?.[0].criteria_structured != null, true);
assert.equal(postGradingStudent.questions?.[0].criteria_generation, undefined);
assert.equal(postGradingStudent.questions?.[0].criteria_generation_meta, undefined);

const feedbackStudent = studentTaskView({
  ...teacherTask,
  task_mode: 'feedback_task',
}, 'student-1');
assert.equal(feedbackStudent.questions?.[0].criteria_text, criteriaText);
assert.equal(feedbackStudent.questions?.[0].criteria_structured != null, true);
assert.equal(feedbackStudent.questions?.[0].criteria_generation, undefined);
assert.equal(feedbackStudent.questions?.[0].criteria_generation_meta, undefined);

assert.equal(teacherTask.questions?.[0].criteria_text, criteriaText);
assert.equal(teacherTask.questions?.[0].criteria_structured != null, true);
assert.deepEqual(teacherTask.questions?.[0].criteria_generation, generatedCandidate);

const snapshot = buildTaskContextSnapshot(
  teacherTask,
  new Date('2026-07-27T12:00:00.000Z'),
);
assert.equal((snapshot.questions?.[0] as any).criteria_text, criteriaText);
assert.equal((snapshot.questions?.[0] as any).criteria_structured != null, true);
assert.deepEqual(
  (snapshot.questions?.[0] as any).criteria_generation,
  generatedCandidate,
);
assert.deepEqual(
  (snapshot.questions?.[0] as any).criteria_generation_meta,
  generated.questions?.[0].criteria_generation_meta,
);
const markingTask = taskForSubmissionContext(
  { task_version: 3, questions: [] },
  snapshot,
);
assert.equal((markingTask.questions?.[0] as any).criteria_text, criteriaText);
assert.equal((markingTask.questions?.[0] as any).criteria_structured != null, true);
assert.deepEqual(
  (markingTask.questions?.[0] as any).criteria_generation,
  generatedCandidate,
);
assert.deepEqual(
  (markingTask.questions?.[0] as any).criteria_generation_meta,
  generated.questions?.[0].criteria_generation_meta,
);

// Exam grading is anchored to the immutable task_context rubric. The criterion
// sum is authoritative for each criteria-backed question.
const gradingContext = {
  schema_version: 1,
  task_mode: 'marked_task',
  questions: [
    {
      id: 'written-structured',
      type: 'text',
      text: 'Explain and support the conclusion.',
      marks: 3,
      criteria_text: 'C1 Analysis (2 marks)\nC2 Evidence (1 mark)',
      criteria_structured: {
        format: 'criterion',
        criteria: [
          {
            id: 'C1',
            name: 'Analysis',
            range: '2',
            details: ['Explains the causal relationship.'],
          },
          {
            id: 'C2',
            name: 'Evidence',
            range: '1',
            details: ['Selects relevant evidence.'],
          },
        ],
      },
    },
    {
      id: 'written-unparsed',
      type: 'text',
      text: 'Evaluate the source.',
      marks: 2,
      criteria_text: 'Evaluate the source using relevant evidence.',
      criteria_structured: null,
    },
    {
      id: 'written-numeric',
      type: 'text',
      text: 'Identify one limitation.',
      marks: 1,
    },
    {
      id: 'objective',
      type: 'multiple_choice',
      text: 'Choose the best answer.',
      marks: 1,
      criteria_text: 'Must not become criterion-marked.',
    },
  ],
};
const gradingAnswers = [
  { question_id: 'written-structured', type: 'text', marks: 3, text: 'Response one.' },
  { question_id: 'written-unparsed', type: 'text', marks: 2, text: 'Response two.' },
  { question_id: 'written-numeric', type: 'text', marks: 1, text: 'Response three.' },
  { question_id: 'objective', type: 'multiple_choice', marks: 1, selected_option_id: 'a' },
];
const validExamBreakdown = validateExamCriterionMarks(
  {
    schema_version: 1,
    kind: 'exam_question_criteria',
    questions: [
      {
        question_id: 'written-structured',
        criteria: [
          {
            criterion_id: 'C1',
            mark: 1.5,
            note: '  Explain the link more explicitly.  ',
            name: 'Forged client name',
            max: 99,
          },
          { criterion_id: 'C2', mark: 1 },
        ],
      },
      {
        question_id: 'written-unparsed',
        criteria: [{ criterion_id: 'C1', mark: 1 }],
      },
    ],
  },
  gradingContext,
  gradingAnswers,
  [
    { question_id: 'written-structured', mark: 2.5 },
    { question_id: 'written-unparsed', mark: 1 },
    { question_id: 'written-numeric', mark: 0.5 },
  ],
);
assert.equal('error' in validExamBreakdown, false);
if ('error' in validExamBreakdown) throw new Error(validExamBreakdown.error);
assert.equal(validExamBreakdown.criterionMarks?.kind, 'exam_question_criteria');
assert.deepEqual(
  validExamBreakdown.criterionMarks?.questions.map((question) => [
    question.question_id,
    question.question_mark,
  ]),
  [
    ['written-structured', 2.5],
    ['written-unparsed', 1],
  ],
);
assert.deepEqual(validExamBreakdown.criterionMarks?.questions[0].criteria[0], {
  criterion_id: 'C1',
  name: 'Analysis',
  max: 2,
  details: ['Explains the causal relationship.'],
  mark: 1.5,
  note: 'Explain the link more explicitly.',
});
assert.deepEqual(validExamBreakdown.criterionMarks?.questions[1].criteria[0], {
  criterion_id: 'C1',
  name: 'Overall response against the captured criteria',
  max: 2,
  details: [],
  mark: 1,
});
assert.deepEqual(
  new Map((validExamBreakdown.questionMarks as any[]).map((mark) => [mark.question_id, mark.mark])),
  new Map([
    ['written-numeric', 0.5],
    ['written-structured', 2.5],
    ['written-unparsed', 1],
  ]),
);

const commentsOnlyRegrade = validateExamCriterionMarks(
  validExamBreakdown.criterionMarks,
  gradingContext,
  gradingAnswers,
  undefined,
);
assert.equal('error' in commentsOnlyRegrade, false);
if ('error' in commentsOnlyRegrade) throw new Error(commentsOnlyRegrade.error);
assert.deepEqual(
  new Map((commentsOnlyRegrade.questionMarks as any[]).map((mark) => [mark.question_id, mark.mark])),
  new Map([
    ['written-structured', 2.5],
    ['written-unparsed', 1],
  ]),
  'a comment-only regrade must preserve and revalidate stored criterion sums',
);

const transitionalNumericRegrade = validateExamCriterionMarks(
  null,
  gradingContext,
  gradingAnswers,
  [{ question_id: 'written-structured', mark: 2 }],
  { allowLegacyNumericGrade: true },
);
assert.deepEqual(
  transitionalNumericRegrade,
  {
    criterionMarks: null,
    questionMarks: [{ question_id: 'written-structured', mark: 2 }],
  },
  'an already-graded numeric row may preserve its former grading shape when criterion_marks is omitted',
);
const newGradeWithoutBreakdown = validateExamCriterionMarks(
  null,
  gradingContext,
  gradingAnswers,
  [{ question_id: 'written-structured', mark: 2 }],
);
assert.equal('error' in newGradeWithoutBreakdown, true);
if ('error' in newGradeWithoutBreakdown) {
  assert.match(newGradeWithoutBreakdown.error, /every criteria-backed written question/i);
}

const conflictingQuestionMark = validateExamCriterionMarks(
  validExamBreakdown.criterionMarks,
  gradingContext,
  gradingAnswers,
  [{ question_id: 'written-structured', mark: 3 }],
);
assert.equal('error' in conflictingQuestionMark, true);
if ('error' in conflictingQuestionMark) {
  assert.match(conflictingQuestionMark.error, /must equal its criterion-mark sum of 2\.5/i);
}

const unknownCriterion = structuredClone(validExamBreakdown.criterionMarks!);
unknownCriterion.questions[0].criteria[0].criterion_id = 'C99';
const unknownCriterionResult = validateExamCriterionMarks(
  unknownCriterion,
  gradingContext,
  gradingAnswers,
  [],
);
assert.equal('error' in unknownCriterionResult, true);
if ('error' in unknownCriterionResult) assert.match(unknownCriterionResult.error, /unknown criterion id/i);

const overAllocated = structuredClone(validExamBreakdown.criterionMarks!);
overAllocated.questions[0].criteria[0].mark = 2.5;
const overAllocatedResult = validateExamCriterionMarks(
  overAllocated,
  gradingContext,
  gradingAnswers,
  [],
);
assert.equal('error' in overAllocatedResult, true);
if ('error' in overAllocatedResult) assert.match(overAllocatedResult.error, /cannot exceed 2 marks/i);

const missingQuestion = structuredClone(validExamBreakdown.criterionMarks!);
missingQuestion.questions.pop();
const missingQuestionResult = validateExamCriterionMarks(
  missingQuestion,
  gradingContext,
  gradingAnswers,
  [],
);
assert.equal('error' in missingQuestionResult, true);
if ('error' in missingQuestionResult) assert.match(missingQuestionResult.error, /every criteria-backed/i);

const mismatchedSnapshot = structuredClone(gradingContext);
mismatchedSnapshot.questions[0].marks = 4;
const mismatchedSnapshotResult = validateExamCriterionMarks(
  validExamBreakdown.criterionMarks,
  mismatchedSnapshot,
  gradingAnswers,
  [],
);
assert.equal('error' in mismatchedSnapshotResult, true);
if ('error' in mismatchedSnapshotResult) assert.match(mismatchedSnapshotResult.error, /do not match the stored submission/i);

const legacyNumericMarks = [{ question_id: 'written-numeric', mark: 0.5 }];
assert.deepEqual(
  validateExamCriterionMarks(null, null, gradingAnswers, legacyNumericMarks),
  { criterionMarks: null, questionMarks: legacyNumericMarks },
  'legacy/context-less exams remain numeric-only',
);
assert.deepEqual(
  validateExamCriterionMarks(
    null,
    { ...gradingContext, task_mode: 'feedback_task' },
    gradingAnswers,
    legacyNumericMarks,
  ),
  { criterionMarks: null, questionMarks: legacyNumericMarks },
  'multi-question feedback-task finals retain their existing numeric grading path',
);

const taskRoute = readFileSync(
  new URL('../api/task.ts', import.meta.url),
  'utf8',
);
assert.equal(
  (taskRoute.match(/enrichWrittenQuestionCriteria\(/g) || []).length,
  6,
  'create/update/outcome-remap calls for feedback and exam questions must remain wired',
);
const createExamBlock = taskRoute.slice(
  taskRoute.indexOf('if (examQuestions) {'),
  taskRoute.indexOf('if (mathsParts) {'),
);
assert.match(createExamBlock, /validateExamQuestionOutcomeMappings/);
assert.match(createExamBlock, /enrichWrittenQuestionCriteria/);
assert.match(createExamBlock, /questionCriteriaWarnings\.push/);

const markedOutcomeRemapBlock = taskRoute.slice(
  taskRoute.indexOf("outcomes !== undefined\n    && questions === undefined\n    && newMode === 'marked_task'"),
  taskRoute.indexOf('const effectiveQuestions ='),
);
assert.match(markedOutcomeRemapBlock, /validateExamQuestions/);
assert.match(markedOutcomeRemapBlock, /validateExamQuestionOutcomeMappings/);
assert.match(markedOutcomeRemapBlock, /enrichWrittenQuestionCriteria/);
assert.match(markedOutcomeRemapBlock, /authoringWarnings\.push/);

const gradeRoute = readFileSync(
  new URL('../api/submission-grade.ts', import.meta.url),
  'utf8',
);
assert.match(
  gradeRoute,
  /select\('id, task_id, student_id, graded_at, answers, question_marks, criterion_marks, task_context,/,
  'grading must load the stored breakdown and immutable task context in one owned submission read',
);
assert.match(
  gradeRoute,
  /validateExamCriterionMarks\([\s\S]{0,800}taskContext[\s\S]{0,800}mergeExamGrade/,
  'captured criterion marks must be validated and reconciled before exam marks are merged',
);
assert.match(
  gradeRoute,
  /patch\.criterion_marks = effectiveExamCriterionMarks/,
  'the normalized per-question breakdown must persist with the exam grade',
);
assert.match(
  gradeRoute,
  /submission\.graded_at[\s\S]{0,160}!sent\('criterion_marks'\)[\s\S]{0,160}criterion_marks == null/,
  'only an already-graded numeric row with an omitted breakdown may use transitional compatibility',
);

const markingPage = readFileSync(
  new URL('../public/mark-submission.html', import.meta.url),
  'utf8',
);
assert.match(
  markingPage,
  /task\.context_is_legacy[\s\S]{0,200}task\.task_mode !== 'marked_task'[\s\S]{0,500}question\.criteria_text/,
  'the teacher criterion form must refuse mutable legacy criteria and remain scoped to marked_task exams',
);
assert.match(
  markingPage,
  /Captured marking criteria[\s\S]{0,3000}exam-criterion-mark-input/,
  'the teacher must see and mark each captured stable criterion',
);
assert.match(
  markingPage,
  /kind:\s*'exam_question_criteria'[\s\S]{0,500}criterionQuestions/,
  'the marking client must send the versioned per-question breakdown',
);
assert.match(
  markingPage,
  /isTransitionalNumericExamGrade[\s\S]{0,700}predates criterion breakdowns/,
  'a deployed numeric grade must remain editable without inventing a retroactive criterion split',
);

const studentFeedbackPage = readFileSync(
  new URL('../public/feedback.html', import.meta.url),
  'utf8',
);
assert.match(
  studentFeedbackPage,
  /const payload = grade && grade\.criterion_marks/,
  'the student breakdown must come from the persisted captured-grade payload',
);
assert.match(
  studentFeedbackPage,
  /Do not fall back to the live[\s\S]{0,250}task question/,
  'the post-grade renderer must document and preserve the immutable-context boundary',
);
assert.match(
  studentFeedbackPage,
  /renderExamAnswerAnnotated[\s\S]{0,180}renderCapturedExamCriterionBreakdown/,
  'captured criteria and criterion marks must render after grading for written exam answers',
);

console.log('Exam per-question criteria checks passed.');
