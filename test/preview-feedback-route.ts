import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { samplePreviewQuestion } from '../api/preview-feedback.js';

const source = readFileSync(
  new URL('../api/preview-feedback.ts', import.meta.url),
  'utf8',
);

assert.match(source, /authoritativeRole\(user\) !== 'teacher'/);
assert.match(source, /\.select\('\*, classes\(teacher_id\)'\)/);
assert.match(source, /\(task\.classes as any\)\?\.teacher_id !== user!\.id/);
assert.match(source, /task\.task_mode !== 'feedback_task' \|\| task\.subject_type !== 'essay'/);
assert.match(source, /generateQuestionFeedback\(/);
assert.match(source, /readiness:\s*\[\]/);
assert.match(source, /skill_assessment: _skillAssessment/);
assert.match(source, /persisted: false/);
assert.doesNotMatch(source, /\.from\('submissions'\)\s*\.insert/s);
assert.doesNotMatch(source, /recordSkillSignals\(/);

const scalar = samplePreviewQuestion({
  question: 'Explain the relationship.',
  total_marks: 4,
  criteria_text: 'Explains the relationship.',
  criteria_structured: { kind: 'criterion' },
  outcomes: [{ id: 'nesa:o1' }],
  instructions: 'Use the supplied source.',
}, '');
assert.equal('error' in scalar, false);
if (!('error' in scalar)) {
  assert.equal(scalar.question.id, 'task-question');
  assert.equal(scalar.question.marks, 4);
  assert.equal(scalar.question.criteria_text, 'Explains the relationship.');
  assert.deepEqual(scalar.question.outcome_ids, ['nesa:o1']);
  assert.equal(scalar.sharedInstructions, 'Use the supplied source.');
}

const hiddenScalar = samplePreviewQuestion({
  question: 'Explain the relationship.',
  total_marks: 4,
  criteria_text: 'Private exam-style criterion.',
  criteria_structured: { kind: 'criterion' },
  hide_criteria_from_students: true,
}, '');
assert.equal('error' in hiddenScalar, false);
if (!('error' in hiddenScalar)) {
  assert.equal(hiddenScalar.question.criteria_text, undefined);
  assert.equal(hiddenScalar.question.criteria_structured, undefined);
}

const selectedWritten = samplePreviewQuestion({
  instructions: 'Shared stem.',
  questions: [
    {
      id: 'q1',
      type: 'multiple_choice',
      text: 'Choose one.',
      marks: 1,
      options: [],
    },
    {
      id: 'q2',
      type: 'text',
      text: 'Explain why.',
      marks: 3,
      criteria_text: 'Explains why.',
    },
  ],
}, 'q2');
assert.equal('error' in selectedWritten, false);
if (!('error' in selectedWritten)) {
  assert.equal(selectedWritten.question.id, 'q2');
  assert.equal(selectedWritten.sharedInstructions, 'Shared stem.');
}
assert.match(
  (samplePreviewQuestion({
    questions: [{
      id: 'q1',
      type: 'multiple_choice',
      text: 'Choose one.',
      marks: 1,
    }],
  }, 'q1') as { error: string }).error,
  /checked deterministically/i,
);
assert.match(
  (samplePreviewQuestion({ questions: [] }, '') as { error: string }).error,
  /does not have a written question/i,
);

const taskDetail = readFileSync(
  new URL('../public/task-detail.html', import.meta.url),
  'utf8',
);
assert.match(
  taskDetail,
  /task\.task_mode !== 'feedback_task' \|\| task\.subject_type !== 'essay'/,
  'the sample panel must be limited to written feedback tasks',
);
assert.match(
  taskDetail,
  /writtenPreviewQuestions\(task\)[\s\S]{0,500}question\.type === 'text'/,
  'multi-question sample preview must only offer written questions',
);
assert.match(
  taskDetail,
  /authFetch\('\/api\/preview-feedback'/,
  'the task-detail sample panel must call the read-only preview endpoint',
);
assert.match(
  taskDetail,
  /data\.preview !== true \|\| data\.persisted !== false/,
  'the UI must reject a response that does not carry the no-persistence contract',
);
assert.match(
  taskDetail,
  /Nothing is saved, and no student submission, profile or record is created or changed/,
  'teachers must see the no-save/no-student-change explanation before generating',
);
assert.match(
  taskDetail,
  /renderSampleFeedback\(data\.feedback\)[\s\S]{0,160}renderTeacherTraceStatus\(data\.teacher_trace\)/,
  'the result must show both student-facing feedback and teacher trace status',
);
assert.doesNotMatch(
  taskDetail,
  /samplePreviewResult[^]*JSON\.stringify\(data\.feedback\)/,
  'preview responses must not be injected as raw JSON/HTML',
);

console.log('Teacher sample-preview route checks passed.');
