import assert from 'node:assert/strict';
import {
  isFeedbackQuestionsTask,
  validateFeedbackQuestions,
  type FeedbackQuestion,
} from '../lib/feedback-questions.js';
import { studentTaskView } from '../lib/exam-questions.js';
import {
  failedAttemptedQuestionIds,
  invalidMcOptionQuestionIds,
  markMcQuestion,
} from '../api/generate-multi-feedback.js';

const validRaw = [{
  id: 'mc-1',
  type: 'multiple_choice',
  text: 'Which statement best explains the result?',
  marks: 1,
  attachments: [],
  options: [
    { id: 'a', text: 'Option A', feedback: 'This confuses correlation with causation.' },
    { id: 'b', text: 'Option B', feedback: 'This matches the relationship shown in the supplied data.' },
  ],
  correct_option_id: 'b',
}];

const validated = validateFeedbackQuestions(validRaw);
assert.equal('error' in validated, false);
if ('error' in validated) throw new Error(validated.error);
assert.equal(validated.questions[0].options?.[0].feedback, validRaw[0].options[0].feedback);

const explicitlyUnmapped = validateFeedbackQuestions([{
  ...validRaw[0],
  outcome_ids: [],
}]);
assert.equal('error' in explicitlyUnmapped, false);
if (!('error' in explicitlyUnmapped)) {
  assert.deepEqual(explicitlyUnmapped.questions[0].outcome_ids, []);
}
assert.equal(isFeedbackQuestionsTask({
  task_mode: 'feedback_task',
  subject_type: 'essay',
  questions: validated.questions,
}), true);
assert.equal(isFeedbackQuestionsTask({
  task_mode: 'feedback_task',
  subject_type: 'maths',
  questions: validated.questions,
}), false);
assert.equal(isFeedbackQuestionsTask({
  task_mode: 'marked_task',
  subject_type: 'essay',
  questions: validated.questions,
}), false);

const missingExplanation = structuredClone(validRaw);
missingExplanation[0].options[0].feedback = '';
const rejected = validateFeedbackQuestions(missingExplanation);
assert.equal('error' in rejected, true);
if ('error' in rejected) assert.match(rejected.error, /feedback for every option/i);

for (const useless of [
  'Correct.',
  'Incorrect.',
  'Try again.',
  'Please try again!',
  'This is wrong.',
  'This is right.',
  'Your answer is not correct.',
  'Not quite.',
]) {
  const shallowExplanation = structuredClone(validRaw);
  shallowExplanation[0].options[0].feedback = useless;
  const shallowRejected = validateFeedbackQuestions(shallowExplanation);
  assert.equal('error' in shallowRejected, true, useless);
  if ('error' in shallowRejected) {
    assert.match(shallowRejected.error, /briefly explain why.*fits|misconception/i, useless);
  }
}

const conciseLegitimate = structuredClone(validRaw);
conciseLegitimate[0].options[0].feedback = 'It reverses cause and effect.';
conciseLegitimate[0].options[1].feedback = 'This fits the data trend.';
assert.equal('error' in validateFeedbackQuestions(conciseLegitimate), false);

const taskView = studentTaskView({
  id: 'task-1',
  questions: validated.questions,
} as any, 'student-1');
assert.equal(JSON.stringify(taskView).includes('correlation with causation'), false);
assert.equal(JSON.stringify(taskView).includes('correct_option_id'), false);

const result = markMcQuestion(
  validated.questions[0] as FeedbackQuestion,
  { text: '', selected_option_id: 'a' },
);
assert.equal(result.mc.correct, false);
assert.equal(result.mc.selected_option_feedback, validRaw[0].options[0].feedback);
assert.equal(result.mc.correct_option_feedback, validRaw[0].options[1].feedback);

const unanswered = markMcQuestion(
  validated.questions[0] as FeedbackQuestion,
  { text: '', selected_option_id: '' },
);
assert.deepEqual(unanswered.mc, {
  selected_option_id: null,
  selected_option_text: null,
  correct: false,
  unanswered: true,
});
const unansweredJson = JSON.stringify(unanswered);
assert.equal(unansweredJson.includes('correct_option_id'), false);
assert.equal(unansweredJson.includes('correct_option_text'), false);
assert.equal(unansweredJson.includes('selected_option_feedback'), false);
assert.equal(unansweredJson.includes('correct_option_feedback'), false);
assert.equal(unansweredJson.includes(validRaw[0].options[0].feedback), false);
assert.equal(unansweredJson.includes(validRaw[0].options[1].feedback), false);
// These are the exact fields the existing renderer reads. Falsy/absent values
// render "You didn't answer this one" and no correct-answer or explanation row.
assert.equal(unanswered.mc.selected_option_text, null);
assert.equal((unanswered.mc as any).correct_option_text, undefined);
assert.equal((unanswered.mc as any).correct_option_feedback, undefined);

const validSelection = new Map([
  ['mc-1', { selected_option_id: 'a' }],
]);
assert.deepEqual(
  invalidMcOptionQuestionIds(validated.questions, validSelection),
  [],
);
assert.deepEqual(
  invalidMcOptionQuestionIds(
    validated.questions,
    new Map([['mc-1', { selected_option_id: '' }]]),
  ),
  [],
);
assert.deepEqual(
  invalidMcOptionQuestionIds(
    validated.questions,
    new Map([['mc-1', { selected_option_id: 'forged-option-id' }]]),
  ),
  ['mc-1'],
);

const forged = markMcQuestion(
  validated.questions[0] as FeedbackQuestion,
  { text: '', selected_option_id: 'forged-option-id' },
);
assert.equal(forged.ok, false);
assert.equal((forged.mc as any).invalid_selection, true);
const forgedJson = JSON.stringify(forged);
assert.equal(forgedJson.includes('correct_option_id'), false);
assert.equal(forgedJson.includes('correct_option_text'), false);
assert.equal(forgedJson.includes('selected_option_feedback'), false);
assert.equal(forgedJson.includes('correct_option_feedback'), false);
assert.equal(forgedJson.includes(validRaw[0].options[0].feedback), false);
assert.equal(forgedJson.includes(validRaw[0].options[1].feedback), false);

assert.deepEqual(
  failedAttemptedQuestionIds([
    { question_id: 'q1', ok: true },
    { question_id: 'q2', ok: false },
  ], ['q1', 'q2']),
  ['q2'],
);
assert.deepEqual(
  failedAttemptedQuestionIds([{ question_id: 'q1', ok: true }], ['q1', 'q-missing']),
  ['q-missing'],
);

console.log('Feedback-question checks passed.');
