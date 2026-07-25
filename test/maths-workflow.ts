import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  alignMathsPartWorking,
  flattenMathsPartWorking,
  sanitiseMathsPartWorking,
  sanitiseMathsWorkingLines,
} from '../lib/maths-submission.js';

const lines = sanitiseMathsWorkingLines([
  null,
  { math: '  x + 1 = 3  ', reasoning: '  subtract one  ' },
  { math: '', reasoning: '   ' },
  { math: 42, reasoning: 'kept without invented maths' },
]);
assert.deepEqual(lines, [
  { math: 'x + 1 = 3', reasoning: 'subtract one' },
  { math: '', reasoning: 'kept without invented maths' },
]);

const longReasoning = 'r'.repeat(1700);
const submittedParts = sanitiseMathsPartWorking([
  {
    part_id: ' part-a ',
    working_lines: [{ math: ' 2 + 2 ', reasoning: longReasoning }],
    input_mode: 'not-a-mode',
  },
  {
    part_id: 'stale-part',
    working_lines: [{ math: 'forged' }],
    input_mode: 'freeform',
  },
  { part_id: '', working_lines: [{ math: 'ignored' }] },
]);
assert.equal(submittedParts[0].part_id, 'part-a');
assert.equal(submittedParts[0].input_mode, 'structured');
assert.equal(submittedParts[0].working_lines[0].reasoning?.length, 1500);

const aligned = alignMathsPartWorking(submittedParts, [
  { id: 'part-a', label: '(a)' },
  { id: 'part-b', label: '(b)' },
]);
assert.deepEqual(aligned.map((part) => part.part_id), ['part-a', 'part-b']);
assert.equal(aligned[0].working_lines.length, 1);
assert.equal(aligned[1].working_lines.length, 0);
assert.equal(aligned.some((part) => part.part_id === 'stale-part'), false);
assert.match(
  flattenMathsPartWorking(aligned, [
    { id: 'part-a', label: '(a)' },
    { id: 'part-b', label: '(b)' },
  ]),
  /^\(a\)\nLine 1: 2 \+ 2[\s\S]*\(b\)\n\(no working\)$/,
);

function inlineScripts(path: string): string[] {
  const html = readFileSync(path, 'utf8');
  return [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .map((match) => match[1])
    .filter((script) => script.trim());
}

const feedbackHtml = readFileSync('public/feedback-maths.html', 'utf8');
assert.match(feedbackHtml, /Revise and get Draft/);
assert.match(feedbackHtml, /Submit current work for marking/);
assert.match(feedbackHtml, /body\.part_working = partWorking/);
assert.match(feedbackHtml, /selected\.question \|\| view\.statusDraft\?\.question[\s\S]*\|\| task\.question/);
assert.match(feedbackHtml, /A final\/graded row intentionally has feedback:null/);
assert.match(feedbackHtml, /selectedMathsGrade\(view\)/);
assert.match(feedbackHtml, /kind === 'maths_multipart' \|\| hasFinalPartWorking/);
assert.match(feedbackHtml, /feedback-maths\.html\?task=' \+ encodeURIComponent\(taskId\) \+ '&draft='/);

const feedbackScript = inlineScripts('public/feedback-maths.html')[0];
const feedbackHarness = new Function(
  'document',
  'sessionStorage',
  'window',
  'history',
  'requireAuth',
  'authFetch',
  'alert',
  'confirm',
  'setTimeout',
  'renderMathInElement',
  `${feedbackScript}
  return {
    mathsFeedbackKind,
    selectedMathsGrade,
    resolveMathsFeedbackView,
    renderDraftNavigation,
    render,
    renderMultipartFeedback
  };`,
);
const fakeContainer = { innerHTML: '' };
const viewHelpers = feedbackHarness(
  { getElementById: () => fakeContainer },
  { getItem: () => null, removeItem: () => undefined },
  { location: { search: '', href: '' } },
  { replaceState: () => undefined },
  async () => null,
  async () => ({ ok: false, json: async () => ({}) }),
  () => undefined,
  () => false,
  () => 0,
  () => undefined,
);

const legacyFeedback = {
  line_annotations: [{ line_index: 0, math_status: 'ok', category: 'ok', comment: 'Located feedback.' }],
  step_gaps: [],
};
assert.equal(viewHelpers.mathsFeedbackKind(legacyFeedback), 'maths');
const pairedView = viewHelpers.resolveMathsFeedbackView([
  {
    id: 'draft-1',
    draft_version: 1,
    question: 'Differentiated question with stored values',
    feedback: legacyFeedback,
    working_lines: [{ math: 'x+1=3' }],
    submitted_for_marking: false,
    graded_at: null,
  },
  {
    id: 'final-2',
    draft_version: 2,
    question: 'Differentiated question with stored values',
    feedback: null,
    working_lines: [{ math: 'x+1=3' }],
    submitted_for_marking: true,
    graded_at: '2026-07-25T00:00:00Z',
  },
], null, 'task-1');
assert.equal(pairedView.selectedDraft.id, 'final-2');
assert.equal(pairedView.isFinalSelection, true);
assert.equal(pairedView.statusDraft.id, 'final-2');
assert.equal(pairedView.gradedDraft.id, 'final-2');
assert.equal(viewHelpers.selectedMathsGrade(pairedView).id, 'final-2');

const historicalView = viewHelpers.resolveMathsFeedbackView(pairedView.drafts, '1', 'task-1');
assert.equal(historicalView.selectedDraft.id, 'draft-1');
assert.equal(historicalView.isFinalSelection, false);
assert.equal(viewHelpers.selectedMathsGrade(historicalView), null);

const finalNavigation = viewHelpers.renderDraftNavigation(pairedView);
assert.match(finalNavigation, /Draft 1/);
assert.match(finalNavigation, /Marked submission/);
assert.match(finalNavigation, /draft=2/);
assert.match(finalNavigation, /draft=2" aria-current="page"/);

// Historical feedback is rendered against its own working and cannot inherit
// the final row's grade, comment, or teacher annotations.
viewHelpers.render(
  legacyFeedback,
  pairedView.drafts[0].working_lines,
  { title: 'Algebra', total_marks: 4, marking_guideline: 'Hidden until final' },
  { question: 'Solve x + 1 = 3' },
  viewHelpers.selectedMathsGrade(historicalView),
  historicalView,
);
assert.match(fakeContainer.innerHTML, /x\+1=3/);
assert.doesNotMatch(fakeContainer.innerHTML, /Marked by your teacher/);

const exactFinal = {
  ...pairedView.drafts[1],
  total_mark: 3,
  teacher_comment: '<great final work>',
  teacher_annotations: [{ line_index: 0, category: 'praise', comment: '<final note>' }],
  working_lines: [{ math: 'x=2', reasoning: 'Checked in the original equation' }],
};
const exactFinalView = viewHelpers.resolveMathsFeedbackView(
  [pairedView.drafts[0], exactFinal],
  '2',
  'task-1',
);
viewHelpers.render(
  {},
  exactFinal.working_lines,
  { title: 'Algebra', total_marks: 4, marking_guideline: 'Award for a checked solution.' },
  { question: 'Solve x + 1 = 3' },
  viewHelpers.selectedMathsGrade(exactFinalView),
  exactFinalView,
);
assert.match(fakeContainer.innerHTML, /Your final working/);
assert.match(fakeContainer.innerHTML, /x=2/);
assert.match(fakeContainer.innerHTML, /3<\/span><span class="hero-max"> \/ 4 marks/);
assert.match(fakeContainer.innerHTML, /&lt;great final work&gt;/);
assert.match(fakeContainer.innerHTML, /&lt;final note&gt;/);
assert.doesNotMatch(fakeContainer.innerHTML, /<great final work>/);

// Marked/quick maths can have only a final row (no maths-kind AI feedback).
// The history resolver must still select and render that exact row.
const gradeOnlyView = viewHelpers.resolveMathsFeedbackView([exactFinal], null, 'task-1');
assert.equal(gradeOnlyView.feedbackDrafts.length, 0);
assert.equal(gradeOnlyView.selectedDraft.id, 'final-2');
assert.equal(viewHelpers.selectedMathsGrade(gradeOnlyView).id, 'final-2');

const multipartFinal = {
  id: 'multipart-final',
  draft_version: 3,
  question: 'Complete both parts',
  feedback: null,
  working_lines: null,
  part_working: [{
    part_id: 'part-a',
    working_lines: [{ math: 'y=7', reasoning: 'Substituted the given value' }],
  }],
  submitted_for_marking: true,
  graded_at: '2026-07-25T00:00:00Z',
  total_mark: 2,
  teacher_comment: 'Multipart final comment',
};
const multipartView = viewHelpers.resolveMathsFeedbackView([multipartFinal], null, 'task-parts');
viewHelpers.renderMultipartFeedback(
  { kind: 'maths_multipart', parts: [{ part_id: 'part-a', label: '(a)' }] },
  [{ id: 'part-a', label: '(a)', text: 'Find y', marks: 2, marking_guideline: 'Valid method.' }],
  multipartFinal.part_working,
  { title: 'Multipart algebra', total_marks: 2 },
  { question: 'Complete both parts' },
  viewHelpers.selectedMathsGrade(multipartView),
  multipartView,
);
assert.match(fakeContainer.innerHTML, /Your final working/);
assert.match(fakeContainer.innerHTML, /y=7/);
assert.match(fakeContainer.innerHTML, /Multipart final comment/);

const markingApi = readFileSync('api/submit-for-marking.ts', 'utf8');
assert.match(markingApi, /sanitiseMathsPartWorking\(part_working\)/);
assert.match(markingApi, /part_working: mathPartWorking/);
assert.match(markingApi, /flattenMathsPartWorking\(mathPartWorking, authoredParts\)/);

for (const path of ['public/feedback-maths.html', 'public/submit-maths.html']) {
  const scripts = inlineScripts(path);
  assert.ok(scripts.length > 0, `${path} must contain an inline application script`);
  scripts.forEach((script) => {
    // Compile only: DOM/auth dependencies intentionally are not executed here.
    new Function(script);
  });
}

console.log('Maths workflow checks passed.');
