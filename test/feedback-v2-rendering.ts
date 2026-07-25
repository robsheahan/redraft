import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { studentTaskDraftView } from '../api/me.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const silentFinalSource = {
  id: 'silent-final',
  submitted_for_marking: true,
  graded_at: null,
  feedback: { top_priority: 'SILENT_SERVER_CANARY' },
  question_marks: [{ question_id: 'q1', mark: 1 }],
};
const silentFinalStudentView = studentTaskDraftView(silentFinalSource);
assert.equal(silentFinalStudentView.feedback, null);
assert.equal(silentFinalStudentView.question_marks, null);
assert.deepEqual(silentFinalSource.feedback, { top_priority: 'SILENT_SERVER_CANARY' }, 'student projection must not mutate the stored row');

const historicalFormativeView = studentTaskDraftView({
  submitted_for_marking: false,
  graded_at: null,
  feedback: { kind: 'multi_question', questions: [] },
  question_marks: [{ question_id: 'q1', mark: 1 }],
});
assert.deepEqual(historicalFormativeView.feedback, { kind: 'multi_question', questions: [] });
assert.equal(historicalFormativeView.question_marks, null);

const gradedFinalView = studentTaskDraftView({
  submitted_for_marking: true,
  graded_at: '2026-07-25T00:00:00Z',
  feedback: { top_priority: 'SILENT_GRADED_CANARY' },
  question_marks: [{ question_id: 'q1', mark: 1 }],
});
assert.equal(gradedFinalView.feedback, null);
assert.deepEqual(gradedFinalView.question_marks, [{ question_id: 'q1', mark: 1 }]);

const gradedHistoricalView = studentTaskDraftView({
  submitted_for_marking: false,
  graded_at: '2026-07-25T00:00:00Z',
  feedback: { kind: 'multi_question', questions: [] },
  question_marks: [{ question_id: 'q1', mark: 1 }],
});
assert.deepEqual(gradedHistoricalView.feedback, { kind: 'multi_question', questions: [] });
assert.deepEqual(gradedHistoricalView.question_marks, [{ question_id: 'q1', mark: 1 }]);
const html = readFileSync(resolve(root, 'public/feedback.html'), 'utf8');

// Parse every inline script as JavaScript. This catches broken quote/concatenation
// edits in the HTML renderer without needing a browser or network access.
const inlineScripts = Array.from(
  html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi),
  (match) => match[1],
).filter((script) => script.trim());
assert.ok(inlineScripts.length > 0, 'feedback.html must contain an inline renderer script');
for (const script of inlineScripts) new Function(script);

const script = inlineScripts.join('\n');
function between(start: string, end: string): string {
  const from = script.indexOf(start);
  assert.notEqual(from, -1, `missing renderer marker: ${start}`);
  const to = script.indexOf(end, from + start.length);
  assert.notEqual(to, -1, `missing renderer marker: ${end}`);
  return script.slice(from, to);
}

// A final take-home row has feedback:null. The renderer must still recognise
// the multi-question family from the stored task or the row/history shape.
const multiDiscriminatorSource = between(
  'function isMultiQuestionFeedbackView(',
  'function renderFeedback(',
);
const isMultiQuestionFeedbackView = new Function(
  `${multiDiscriminatorSource}; return isMultiQuestionFeedbackView;`,
)() as (feedback: any, drafts: any[], version: number, task: any, handoffAnswers?: any[]) => boolean;
const priorMultiFeedback = {
  draft_version: 1,
  feedback: { kind: 'multi_question', questions: [] },
  submitted_for_marking: false,
};
const finalMultiRow = {
  draft_version: 2,
  feedback: null,
  answers: [{ question_id: 'q1', text: 'My final answer' }],
  submitted_for_marking: true,
};
assert.equal(
  isMultiQuestionFeedbackView(null, [finalMultiRow], 2, {}),
  true,
  'a feedback:null final answer row must identify the multi family from its own answer snapshot',
);
assert.equal(
  isMultiQuestionFeedbackView(
    null,
    [],
    2,
    { task_mode: 'quick_task', subject_type: 'essay', questions: [{ id: 'q1' }] },
    finalMultiRow.answers,
  ),
  true,
  'the first paint must recognise a multi final directly from its handoff answer snapshot',
);
assert.equal(
  isMultiQuestionFeedbackView(null, [finalMultiRow], 2, {
    task_mode: 'feedback_task',
    subject_type: 'essay',
    questions: [{ id: 'q1' }],
  }),
  true,
  'the stored take-home task family must identify a final multi row even without prior AI drafts',
);
assert.equal(
  isMultiQuestionFeedbackView(null, [{ draft_version: 2, draft_text: 'Essay' }], 2, {
    task_mode: 'feedback_task',
    subject_type: 'essay',
    questions: [],
  }),
  false,
  'a single written response must stay on the single-response renderer',
);

const renderFeedbackDispatch = between(
  'function renderFeedback(',
  '// The model very occasionally returns a field',
);
assert.match(renderFeedbackDispatch, /isMultiQuestionFeedbackView\(fb, drafts, currentVersion, task, initialAnswers\)/);
assert.ok(
  renderFeedbackDispatch.indexOf('isMultiQuestionFeedbackView') <
    renderFeedbackDispatch.indexOf("currentSubmitAnswers = null"),
  'multi-family dispatch must happen before single-response state/rendering',
);
assert.match(
  script,
  /var finalSubmission = drafts\.filter\(function\(d\) \{ return d\.submitted_for_marking; \}\)[\s\S]{0,180}var picked = graded \|\| finalSubmission \|\| withFb/,
  'direct task loads must default to the feedback:null final row before an earlier AI draft',
);

const multiRenderer = between(
  'function renderMultiQuestionFeedback(',
  'function renderFinalMultiQuestionSubmissionHtml(',
);
assert.match(multiRenderer, /mqIsFinalSubmission/);
assert.match(multiRenderer, /teacherGrade\s*\?\s*renderExamTeacherMarkHtml\(teacherGrade, task, teacherAnns\)/);
assert.match(multiRenderer, /renderFinalMultiQuestionSubmissionHtml\(finalSubmission, task\)/);
assert.ok(
  multiRenderer.indexOf('if (mqIsFinalSubmission)') < multiRenderer.indexOf('order.forEach'),
  'the final row must return before the AI-draft per-question loop',
);

// Execute the ungraded-final renderer. It must escape snapshots and explicitly
// strip a cached MC answer key before delegating to the read-only option view.
const finalMultiRendererSource = between(
  'function renderFinalMultiQuestionSubmissionHtml(',
  'function renderTeacherMarkHtml(',
);
let delegatedQuestion: any = undefined;
const renderFinalMultiQuestionSubmissionHtml = new Function(
  'e',
  'renderExamGradedMc',
  'renderExamAnswerAnnotated',
  `${finalMultiRendererSource}; return renderFinalMultiQuestionSubmissionHtml;`,
)(
  (value: unknown) => String(value == null ? '' : value).replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!,
  ),
  (_answer: any, question: any) => {
    delegatedQuestion = question;
    return '<div>MC answer</div>';
  },
  (answer: string) => `<div>${answer}</div>`,
) as (submission: any, task: any) => string;
const ungradedFinalHtml = renderFinalMultiQuestionSubmissionHtml(
  {
    answers: [{
      question_id: 'mc-1',
      question_text: '<script>unsafe question</script>',
      type: 'multiple_choice',
      selected_option_id: 'b',
      marks: 1,
    }],
  },
  {
    questions: [{
      id: 'mc-1',
      text: 'Fallback',
      correct_option_id: 'a',
      options: [{ id: 'a', text: 'Secret key' }, { id: 'b', text: 'Chosen' }],
    }],
  },
);
assert.match(ungradedFinalHtml, /Submitted for marking/);
assert.match(ungradedFinalHtml, /&lt;script&gt;unsafe question&lt;\/script&gt;/);
assert.doesNotMatch(ungradedFinalHtml, /<script>/);
assert.equal(delegatedQuestion.correct_option_id, null, 'an ungraded final view must never trust or reveal a cached MC key');

// Exercise the real page dispatcher for a single-response final row. Pending
// marking must show the exact locked text (and attachment row), not a formative
// footer or a prompt to open a teacher tab that does not exist.
let renderedAttachments: any = null;
const pageContainer = { innerHTML: '' };
const pageDocument = {
  body: { appendChild: () => undefined },
  createElement: () => ({ className: '', innerHTML: '', remove: () => undefined }),
  getElementById: (id: string) => id === 'content' ? pageContainer : null,
  querySelector: () => null,
  querySelectorAll: () => [],
};
const pageWindow: any = {
  location: { search: '', href: '' },
  Attachments: {
    renderAttachmentList: (_target: any, options: any) => { renderedAttachments = options; },
  },
  scrollTo: () => undefined,
};
const pageHarness = new Function(
  'document',
  'sessionStorage',
  'window',
  'history',
  'authFetch',
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'alert',
  'confirm',
  'Attachments',
  `${script}
  return {
    renderFeedback,
    setTask: function(task) { currentTask = task; },
    setActiveView: function(view) { activeView = view; },
    setInitialAnswers: function(answers) { initialAnswers = answers; }
  };`,
)(
  pageDocument,
  { getItem: () => null, removeItem: () => undefined, setItem: () => undefined },
  pageWindow,
  { replaceState: () => undefined },
  async () => ({ ok: false, json: async () => ({}) }),
  () => 0,
  () => undefined,
  () => 0,
  () => undefined,
  () => undefined,
  () => false,
  pageWindow.Attachments,
) as {
  renderFeedback: (fb: any, meta: any, drafts: any[], version: number, text: string) => void;
  setTask: (task: any) => void;
  setActiveView: (view: string) => void;
  setInitialAnswers: (answers: any[]) => void;
};
pageHarness.setTask({
  task_id: 'written-task',
  title: 'Final essay',
  task_mode: 'feedback_task',
  subject_type: 'essay',
  questions: null,
});
const ungradedWrittenFinal = {
  id: 'written-final',
  draft_version: 2,
  draft_text: 'Final <response> with a decisive conclusion.',
  feedback: null,
  submitted_for_marking: true,
  graded_at: null,
  student_attachments: [{ name: 'evidence.pdf' }],
};
pageHarness.setActiveView('feedback');
pageHarness.renderFeedback(
  null,
  { task_id: 'written-task', draftVersion: 2, maxDrafts: 3 },
  [ungradedWrittenFinal],
  2,
  ungradedWrittenFinal.draft_text,
);
assert.match(pageContainer.innerHTML, /Submitted for marking/);
assert.match(pageContainer.innerHTML, /Your final submission/);
assert.match(pageContainer.innerHTML, /Final &lt;response&gt; with a decisive conclusion\./);
assert.doesNotMatch(pageContainer.innerHTML, /Open the &quot;Marked by your teacher&quot; tab/);
assert.doesNotMatch(pageContainer.innerHTML, /This is formative feedback on a draft/);
assert.equal(renderedAttachments.submissionId, 'written-final');

// Switching from a marked final row back to an AI draft must reset the stale
// teacher-tab state so that the historical feedback panel is visible.
const gradedWrittenFinal = {
  ...ungradedWrittenFinal,
  graded_at: '2026-07-25T00:00:00Z',
  total_mark: 8,
  teacher_comment: '<specific teacher comment>',
};
pageHarness.setActiveView('feedback');
pageHarness.renderFeedback(
  null,
  { task_id: 'written-task', draftVersion: 2, maxDrafts: 3 },
  [gradedWrittenFinal],
  2,
  gradedWrittenFinal.draft_text,
);
assert.match(pageContainer.innerHTML, /Marked by your teacher/);
assert.match(pageContainer.innerHTML, /&lt;specific teacher comment&gt;/);
pageHarness.renderFeedback(
  { overall: { summary: 'Historical AI feedback.' } },
  { task_id: 'written-task', draftVersion: 1, maxDrafts: 3 },
  [
    {
      id: 'written-draft',
      draft_version: 1,
      draft_text: 'Earlier draft response.',
      feedback: { overall: { summary: 'Historical AI feedback.' } },
      submitted_for_marking: false,
      graded_at: null,
    },
    gradedWrittenFinal,
  ],
  1,
  'Earlier draft response.',
);
assert.match(pageContainer.innerHTML, /id="view-feedback"/);
assert.doesNotMatch(pageContainer.innerHTML, /id="view-feedback" hidden/);
assert.match(pageContainer.innerHTML, /Historical AI feedback\./);
assert.doesNotMatch(pageContainer.innerHTML, /specific teacher comment/);

// Silent analytics stored on marked/quick final rows are not student feedback.
// The exact final response and teacher marking remain visible, but the Haiku
// signal copy must never be rendered or offered as a Feedback tab.
pageHarness.setTask({
  task_id: 'quick-written-task',
  title: 'Quick written task',
  task_mode: 'quick_task',
  subject_type: 'essay',
  questions: null,
  total_marks: 5,
});
const silentSignal = {
  what_youve_done_well: { summary: ['SILENT_ANALYTICS_CANARY'] },
  top_priority: 'SILENT_PRIORITY_CANARY',
};
const quickFinal = {
  id: 'quick-final',
  draft_version: 1,
  draft_text: 'The exact directly submitted response.',
  feedback: silentSignal,
  submitted_for_marking: true,
  graded_at: '2026-07-25T00:00:00Z',
  total_mark: 4,
  teacher_comment: 'Teacher-visible final comment.',
};
pageHarness.setActiveView('feedback');
pageHarness.renderFeedback(
  silentSignal,
  { task_id: 'quick-written-task', draftVersion: 1, maxDrafts: 3, submittedForMarking: true },
  [quickFinal],
  1,
  quickFinal.draft_text,
);
assert.match(pageContainer.innerHTML, /The exact directly submitted response\./);
assert.match(pageContainer.innerHTML, /Teacher-visible final comment\./);
assert.doesNotMatch(pageContainer.innerHTML, /SILENT_ANALYTICS_CANARY/);
assert.doesNotMatch(pageContainer.innerHTML, /SILENT_PRIORITY_CANARY/);
assert.doesNotMatch(pageContainer.innerHTML, /data-view="feedback"/);

const submitHtml = readFileSync(resolve(root, 'public/submit.html'), 'utf8');
assert.match(
  submitHtml,
  /const studentVisibleFeedback = currentTask\.task_mode === 'feedback_task' && !latest\.submitted_for_marking[\s\S]{0,140}feedback: studentVisibleFeedback/,
  'submit handoff must strip silent analytics and final-row feedback before feedback.html first paint',
);
assert.match(submitHtml, /submittedForMarking: !!latest\.submitted_for_marking/);

// Before the background history refetch completes, a final multi handoff is
// still rendered per-question from its answer snapshot (never as one flattened
// essay and never as a failed AI-feedback draft).
pageHarness.setTask({
  task_id: 'quick-multi-task',
  title: 'Quick multi task',
  task_mode: 'quick_task',
  subject_type: 'essay',
  questions: [{ id: 'q1', type: 'text', text: 'Explain the evidence.', marks: 3 }],
});
pageHarness.setInitialAnswers([{
  question_id: 'q1',
  type: 'text',
  question_text: 'Explain the evidence.',
  marks: 3,
  text: 'My exact final explanation.',
}]);
pageHarness.renderFeedback(
  null,
  {
    task_id: 'quick-multi-task',
    draftVersion: 1,
    maxDrafts: 3,
    submittedForMarking: true,
  },
  [],
  1,
  'Question 1\\nMy exact final explanation.',
);
assert.match(pageContainer.innerHTML, /Final submission/);
assert.match(pageContainer.innerHTML, /My exact final explanation\./);
assert.doesNotMatch(pageContainer.innerHTML, /couldn&#39;t generate feedback/i);

const singleActions = between(
  '// V2 revision actions are one coherent, prioritised plan.',
  '// Legacy feedback',
);
assert.match(singleActions, /var actionId = 'A' \+ \(actionIndex \+ 1\)/);
assert.match(singleActions, /feedback-action-id/);
assert.match(singleActions, /e\(actionId\)/);
assert.match(singleActions, /action\.criterion_reference/);
assert.match(singleActions, /e\(action\.criterion_reference\)/);

const multiActions = between(
  'var mqActions = Array.isArray(qfb.revision_actions)',
  'var mqHideCriteriaFeedback',
);
assert.match(multiActions, /var mqActionId = 'A' \+ \(actionIndex \+ 1\)/);
assert.match(multiActions, /feedback-action-id/);
assert.match(multiActions, /e\(mqActionId\)/);
assert.match(multiActions, /action\.criterion_reference/);
assert.match(multiActions, /e\(action\.criterion_reference\)/);

const taskAlignment = between(
  '// V2 task alignment keeps the judgement and its exact evidence together.',
  '// V2 revision actions are one coherent, prioritised plan.',
);
assert.match(taskAlignment, /taskAlignment\.status/);
assert.match(taskAlignment, /e\(taskAlignment\.summary\)/);
assert.match(taskAlignment, /e\(taskAlignment\.evidence_quote\)/);
assert.match(script, /e\(mqTaskAlignment\.summary\)/);
assert.match(script, /e\(mqTaskAlignment\.evidence_quote\)/);

// Both legacy fallbacks remain present: V2 rendering is additive.
assert.match(singleActions, /if \(revisionActions\.length\)/);
assert.match(singleActions, /\} else \{/);
assert.match(script, /\/\/ Legacy feedback\s*\/\/ Top priority/);
assert.match(multiActions, /if \(mqActions\.length\)/);
assert.match(multiActions, /\} else \{/);

// Execute the real annotation-card renderer in isolation. V2 issue notes show
// their A# link, while legacy/strength notes remain unchanged. All model text
// must still pass through the page's HTML escaper.
const annotationFunctionSource = between(
  'function renderAnnotationCardsHtml(',
  'function switchView(',
);
const escapeHtml = (value: unknown) =>
  String(value == null ? '' : value).replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!,
  );
const renderAnnotationCardsHtml = new Function(
  'e',
  'CATEGORY_LABELS',
  `${annotationFunctionSource}; return renderAnnotationCardsHtml;`,
)(escapeHtml, { depth: 'Depth', strength: 'Strength' }) as
  (annotations: any[], actionCount?: number) => string;

const linked = renderAnnotationCardsHtml([{
  category: 'depth',
  quote: '<source quote>',
  comment: '<img src=x onerror=alert(1)>',
  linked_improvement_index: 0,
}], 2);
assert.match(linked, /Linked to A1/);
assert.match(linked, /&lt;source quote&gt;/);
assert.match(linked, /&lt;img src=x onerror=alert\(1\)&gt;/);
assert.doesNotMatch(linked, /<img src=x/);

const legacy = renderAnnotationCardsHtml([{
  category: 'depth',
  quote: 'A legacy quote',
  comment: 'A legacy note',
  linked_improvement_index: 0,
}], 0);
assert.doesNotMatch(legacy, /Linked to A1/);

const strength = renderAnnotationCardsHtml([{
  category: 'strength',
  quote: 'A useful choice',
  comment: 'Keep this.',
  linked_improvement_index: 0,
}], 2);
assert.doesNotMatch(strength, /Linked to A1/);

console.log('Written V2 feedback rendering checks passed.');
