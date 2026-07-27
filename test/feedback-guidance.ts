import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {
  compileFeedbackGuidance,
  feedbackGuidanceFingerprint,
  feedbackGuidanceHash,
  feedbackGuidanceRequirementSource,
  normaliseFeedbackGuidance,
  prohibitedFeedbackGuidanceDirective,
  scopeFeedbackGuidance,
  type FeedbackGuidance,
} from '../lib/feedback-guidance.js';
import {
  validateGoldWrittenFeedback,
  visibleFeedbackRequirementSource,
  type FeedbackQualityContext,
  type GoldWrittenFeedback,
} from '../lib/feedback-quality.js';
import { extractTeacherTrace } from '../lib/feedback-trace.js';
import { buildUserPrompt } from '../prompts/feedback-system.js';
import {
  buildShortAnswerSystem,
  buildShortAnswerUser,
} from '../prompts/multi-question-feedback-system.js';
import {
  buildMathsHolisticSystem,
  buildMathsPerLineDiagnosticSystem,
  buildMathsPerLineUserPrompt,
} from '../prompts/maths-system.js';

const structured: FeedbackGuidance = {
  version: 1,
  safe_to_mention: [
    {
      id: 'task-priority',
      kind: 'priority',
      text: 'Compare Source A and Source B.',
      scope: { kind: 'task' },
    },
    {
      id: 'q2-only',
      kind: 'look_for',
      text: 'Check the policy consequence in question two.',
      scope: { kind: 'question', question_id: 'q2' },
    },
  ],
  private_anchors: [
    {
      id: 'q1-anchor',
      kind: 'fact_anchor',
      text: 'The source date creates a reliability limitation.',
      scope: { kind: 'question', question_id: 'q1' },
    },
    {
      id: 'part-a-anchor',
      kind: 'misconception',
      text: 'Do not confuse the referendum with the later election.',
      scope: { kind: 'part', question_id: 'q1', part_id: 'a' },
    },
  ],
};

// Scope task-wide guidance into every target, then add only matching question
// and part items. G# ids stay based on the full object, not the scoped subset.
const q1PartA = scopeFeedbackGuidance(structured, {
  questionId: 'q1',
  partId: 'a',
});
assert.deepEqual(
  q1PartA.guidance.safe_to_mention.map((item) => item.id),
  ['task-priority'],
);
assert.deepEqual(
  q1PartA.guidance.private_anchors.map((item) => item.id),
  ['q1-anchor', 'part-a-anchor'],
);
const q1PartB = scopeFeedbackGuidance(structured, {
  questionId: 'q1',
  partId: 'b',
});
assert.deepEqual(
  q1PartB.guidance.private_anchors.map((item) => item.id),
  ['q1-anchor'],
);

const scopedCompiled = compileFeedbackGuidance(structured, {
  target: { questionId: 'q1', partId: 'a' },
  sources: {
    taskSource: 'Compare Source A and Source B, then assess their reliability.',
    draft: 'Source A is earlier than Source B.',
  },
});
assert.deepEqual(scopedCompiled.guidanceIds, ['G1', 'G2', 'G3', 'G4']);
assert.deepEqual(scopedCompiled.sourceItemIds, [
  'task-priority',
  'q2-only',
  'q1-anchor',
  'part-a-anchor',
]);
assert.deepEqual(scopedCompiled.appliedItemIds, ['G1', 'G3', 'G4']);
assert.deepEqual(scopedCompiled.outOfScopeGuidanceIds, ['G2']);
assert.deepEqual(scopedCompiled.supportedPriorityIds, ['G1']);
assert.deepEqual(scopedCompiled.privateAnchors, [
  {
    guidanceId: 'G3',
    sourceItemId: 'q1-anchor',
    text: 'The source date creates a reliability limitation.',
  },
  {
    guidanceId: 'G4',
    sourceItemId: 'part-a-anchor',
    text: 'Do not confuse the referendum with the later election.',
  },
]);
assert.match(scopedCompiled.prompt, /TEACHER-ONLY GUIDANCE TRACE/);
assert.match(scopedCompiled.prompt, /G1 \(priority\).*supported by visible evidence/);
assert.doesNotMatch(scopedCompiled.prompt, /q2-only/);
assert.match(scopedCompiled.prompt, /OUT-OF-SCOPE GUIDANCE IDS.*G2/);

// The browser/database `{ version, items }` contract maps into the same
// safe/private compiler without losing kind or scope semantics.
const storedShape = normaliseFeedbackGuidance({
  version: 1,
  items: [
    {
      id: 'stored-priority',
      kind: 'prioritise',
      scope: { kind: 'question', id: 'q1' },
      text: 'Compare Source A and Source B.',
    },
    {
      id: 'stored-private',
      kind: 'private_anchor',
      scope: { kind: 'part', id: 'a' },
      text: 'The concealed lunar archive discrepancy is the checking anchor.',
    },
  ],
});
assert.equal(storedShape.ok, true);
assert.equal(storedShape.guidance.safe_to_mention[0]?.kind, 'priority');
assert.deepEqual(storedShape.guidance.safe_to_mention[0]?.scope, {
  kind: 'question',
  question_id: 'q1',
});
assert.equal(storedShape.guidance.private_anchors[0]?.kind, 'fact_anchor');
assert.deepEqual(storedShape.value, {
  version: 1,
  items: [
    {
      id: 'stored-priority',
      kind: 'prioritise',
      text: 'Compare Source A and Source B.',
      scope: { kind: 'question', id: 'q1' },
    },
    {
      id: 'stored-private',
      kind: 'private_anchor',
      text: 'The concealed lunar archive discrepancy is the checking anchor.',
      scope: { kind: 'part', id: 'a' },
    },
  ],
});

const unsupportedPriority = compileFeedbackGuidance({
  version: 1,
  safe_to_mention: [{
    id: 'invented-count',
    kind: 'priority',
    text: 'Include three recent Australian statistics.',
    scope: { kind: 'task' },
  }],
  private_anchors: [],
}, {
  sources: {
    taskSource: 'Explain one consequence of the policy.',
    draft: 'The policy changed public confidence.',
  },
});
assert.deepEqual(unsupportedPriority.supportedPriorityIds, []);
assert.deepEqual(unsupportedPriority.unsupportedPriorityIds, ['G1']);
assert.deepEqual(unsupportedPriority.appliedItemIds, []);
assert.match(unsupportedPriority.prompt, /checking cue only; not a supported priority/);

const alternativeAndDeEmphasis = compileFeedbackGuidance({
  version: 1,
  safe_to_mention: [
    {
      id: 'accepted-method',
      kind: 'accept',
      text: 'A graphical method is a valid alternative to algebraic substitution.',
      scope: { kind: 'task' },
    },
    {
      id: 'minor-expression',
      kind: 'de_emphasise',
      text: 'Do not make minor expression issues the main revision priority.',
      scope: { kind: 'task' },
    },
  ],
  private_anchors: [],
});
assert.match(
  alternativeAndDeEmphasis.prompt,
  /accept item identifies a valid alternative that must not be penalised/i,
);
assert.match(
  alternativeAndDeEmphasis.prompt,
  /de_emphasise or avoid item should not become a revision priority/i,
);
assert.match(
  alternativeAndDeEmphasis.prompt,
  /prevented an accepted alternative from being penalised/i,
);
assert.deepEqual(alternativeAndDeEmphasis.appliedItemIds, ['G1', 'G2']);

// Legacy notes are conservatively migrated to private anchors because existing
// free text may contain welfare, adjustment or other sensitive context.
const legacy = normaliseFeedbackGuidance(
  'Watch for the concealed lunar archive discrepancy.',
);
assert.equal(legacy.ok, true);
assert.equal(legacy.guidance.safe_to_mention.length, 0);
assert.equal(legacy.guidance.private_anchors[0]?.id, 'legacy-teacher-notes');
assert.equal(legacy.guidance.private_anchors[0]?.kind, 'look_for');
assert.equal(legacy.value.items[0]?.kind, 'private_anchor');
const legacyCompiled = compileFeedbackGuidance(
  'Watch for the concealed lunar archive discrepancy.',
);
assert.equal(
  legacyCompiled.privateAnchorText,
  'Watch for the concealed lunar archive discrepancy.',
);
assert.equal(legacyCompiled.safeToMentionText, '');
assert.equal(legacyCompiled.hiddenText, legacyCompiled.privateAnchorText);
assert.equal(legacyCompiled.privateAnchors.length, 1);

const longLegacy = normaliseFeedbackGuidance('x'.repeat(2_401));
assert.equal(longLegacy.ok, true);
assert.equal(longLegacy.guidance.safe_to_mention.length, 0);
assert.equal(longLegacy.guidance.private_anchors.length, 4);
assert.equal(
  longLegacy.guidance.private_anchors.reduce((sum, item) => sum + item.text.length, 0),
  2_000,
);
assert.equal(
  longLegacy.guidance.private_anchors.every((item) => item.text.length <= 600),
  true,
);
assert.match(longLegacy.warnings.join(' '), /capped at 2000 total characters/);
const awkwardLegacy = normaliseFeedbackGuidance(
  `${`${'x'.repeat(340)} `.repeat(5)}retained-tail`,
);
assert.equal(awkwardLegacy.guidance.private_anchors.length, 4);
assert.match(
  awkwardLegacy.guidance.private_anchors.at(-1)?.text || '',
  /retained-tail$/,
);

const fourPriorities = normaliseFeedbackGuidance({
  version: 1,
  items: Array.from({ length: 4 }, (_, index) => ({
    id: `priority-${index + 1}`,
    kind: 'prioritise',
    scope: { kind: 'task' },
    text: `Priority ${index + 1}`,
  })),
});
assert.equal(fourPriorities.ok, false);
assert.equal(fourPriorities.guidance.safe_to_mention.length, 3);
assert.match(fourPriorities.errors.join(' '), /no more than 3 prioritise/);

const fourWatchItems = normaliseFeedbackGuidance({
  version: 1,
  items: Array.from({ length: 4 }, (_, index) => ({
    id: `watch-${index + 1}`,
    kind: 'watch_for',
    scope: { kind: 'task' },
    text: `Watch ${index + 1}`,
  })),
});
assert.equal(fourWatchItems.ok, true);
assert.equal(fourWatchItems.guidance.safe_to_mention.length, 4);

const oversizedStructuredInput = {
  version: 1,
  items: Array.from({ length: 4 }, (_, index) => ({
    id: `bounded-${index + 1}`,
    kind: 'watch_for',
    scope: { kind: 'task' },
    text: String(index + 1).repeat(501),
  })),
};
const oversizedStructured = normaliseFeedbackGuidance(oversizedStructuredInput);
assert.equal(oversizedStructured.ok, false);
assert.match(oversizedStructured.errors.join(' '), /2000-character total limit/);
assert.equal(
  oversizedStructured.guidance.safe_to_mention.reduce(
    (sum, item) => sum + item.text.length,
    0,
  ),
  2_000,
);
assert.match(
  compileFeedbackGuidance(oversizedStructuredInput).errors.join(' '),
  /2000-character total limit/,
);

// Browser-editor parity: opaque legacy text remains private, the stricter
// priority cap is visible before save, scoped summaries retain their target,
// and examples follow the selected authoring context.
const browserGuidanceSource = readFileSync(
  new URL('../public/js/feedback-guidance.js', import.meta.url),
  'utf8',
);
const browserGuidanceWindow: Record<string, any> = {};
vm.runInNewContext(browserGuidanceSource, {
  window: browserGuidanceWindow,
  URL,
  Map,
  Set,
  WeakMap,
  JSON,
  Math,
  Number,
  Object,
  String,
  Array,
  RegExp,
  Date,
});
const browserGuidance = browserGuidanceWindow.FeedbackGuidanceUI;
assert.ok(browserGuidance);

const browserLegacy = JSON.parse(JSON.stringify(browserGuidance.normalise(
  null,
  'Use the supplied worked solution when checking accuracy.',
)));
assert.equal(browserLegacy.items.length, 1);
assert.equal(browserLegacy.items[0]?.kind, 'private_anchor');
assert.deepEqual(browserLegacy.items[0]?.scope, { kind: 'task' });

const browserFourPriorities = {
  version: 1,
  items: Array.from({ length: 4 }, (_, index) => ({
    id: `browser-priority-${index + 1}`,
    kind: 'prioritise',
    scope: { kind: 'task' },
    text: `Priority ${index + 1}`,
  })),
};
assert.equal(browserGuidance.normalise(browserFourPriorities).items.length, 4);
assert.equal(browserGuidance.maxPerKind.prioritise, 3);
assert.equal(browserGuidance.maxPerKind.watch_for, 4);
const browserPriorityLimit = browserGuidance.validate(browserFourPriorities);
assert.equal(browserPriorityLimit.ok, false);
assert.match(browserPriorityLimit.error, /no more than 3 priority items/i);

const scopedSummaryGuidance = {
  version: 1,
  items: [
    {
      id: 'whole-task',
      kind: 'prioritise',
      scope: { kind: 'task' },
      text: 'Keep the central reasoning visible.',
    },
    {
      id: 'question-two',
      kind: 'watch_for',
      scope: { kind: 'question', id: 'q2' },
      text: 'Check the comparison in the second response.',
    },
    {
      id: 'missing-part-label',
      kind: 'private_anchor',
      scope: { kind: 'part', id: 'p9' },
      text: 'Use the accepted result only as a checking anchor.',
    },
  ],
};
assert.equal(
  browserGuidance.legacySummary(scopedSummaryGuidance),
  [
    'Prioritise: Keep the central reasoning visible.',
    'Watch for: Check the comparison in the second response.',
    'Private check: Use the accepted result only as a checking anchor.',
  ].join('\n'),
);
assert.equal(
  browserGuidance.legacySummary(scopedSummaryGuidance, [
    { kind: 'question', id: 'q2', label: 'Question 2' },
  ]),
  [
    'Prioritise [Whole task]: Keep the central reasoning visible.',
    'Watch for [Question 2]: Check the comparison in the second response.',
    'Private check [Part p9]: Use the accepted result only as a checking anchor.',
  ].join('\n'),
);
assert.match(
  browserGuidance.placeholderFor('prioritise', { subjectType: 'maths' }),
  /reasoning shown between steps/i,
);
assert.match(
  browserGuidance.placeholderFor('accept', { course: 'Mathematics Advanced' }),
  /graphical or algebraic method/i,
);
assert.match(
  browserGuidance.placeholderFor('prioritise', { subjectType: 'essay' }),
  /evidence supports the central claim/i,
);

// The authoring UI warns only when private guidance appears to create a
// student obligation that is absent from the visible context.
const hiddenCount = browserGuidance.detectHiddenRequirement(
  'Include at least three scholarly sources.',
  { instructions: 'Explain the policy consequence.', criteria: '' },
  'prioritise',
);
assert.equal(hiddenCount?.kind, 'count');
assert.equal(
  browserGuidance.detectHiddenRequirement(
    'Include at least three scholarly sources.',
    { instructions: 'Use at least 3 scholarly sources when explaining the consequence.' },
    'prioritise',
  ),
  null,
);
assert.equal(
  browserGuidance.detectHiddenRequirement(
    'Include at least three scholarly sources.',
    { instructions: 'Use at least 3 sources when explaining the consequence.' },
    'prioritise',
  )?.kind,
  'count',
);
assert.equal(
  browserGuidance.detectHiddenRequirement(
    'Include three recent Australian statistics.',
    { instructions: 'Use two Australian statistics in the response.' },
    'watch_for',
  )?.kind,
  'count',
);
assert.equal(
  browserGuidance.detectHiddenRequirement(
    'Include at least three scholarly sources.',
    { instructions: 'Use two scholarly sources when explaining the consequence.' },
    'prioritise',
  )?.kind,
  'count',
);

const hiddenEvidence = browserGuidance.detectHiddenRequirement(
  'Check that every claim is supported with relevant evidence.',
  { instructions: 'Explain the policy consequence.', criteria: '' },
  'watch_for',
);
assert.equal(hiddenEvidence?.kind, 'evidence');
assert.equal(
  browserGuidance.detectHiddenRequirement(
    'Check that every claim is supported with relevant evidence.',
    { criteria: 'Claims are supported with relevant evidence.' },
    'watch_for',
  ),
  null,
);

assert.equal(
  browserGuidance.detectHiddenRequirement(
    'Students must solve using substitution.',
    { instructions: 'Solve the equation.' },
    'private_anchor',
  )?.kind,
  'method_or_format',
);
assert.equal(
  browserGuidance.detectHiddenRequirement(
    'Students must solve using substitution.',
    { instructions: 'Solve the equation using substitution.' },
    'private_anchor',
  ),
  null,
);
assert.equal(
  browserGuidance.detectHiddenRequirement(
    'Write the response as a report.',
    { instructions: 'Explain your findings.' },
    'prioritise',
  )?.kind,
  'method_or_format',
);
assert.equal(
  browserGuidance.detectHiddenRequirement(
    'Use this accepted method only to check accuracy; never reveal it.',
    { instructions: '' },
    'private_anchor',
  ),
  null,
);
assert.equal(
  browserGuidance.detectHiddenRequirement(
    'Accept either the graphical or algebraic method.',
    { instructions: '' },
    'accept',
  ),
  null,
);
assert.equal(
  browserGuidance.detectHiddenRequirement(
    'Check for sign errors when rearranging the equation.',
    { instructions: '' },
    'watch_for',
  ),
  null,
);

const newTaskAuthoringSource = readFileSync(
  new URL('../public/new-task.html', import.meta.url),
  'utf8',
);
const taskDetailAuthoringSource = readFileSync(
  new URL('../public/task-detail.html', import.meta.url),
  'utf8',
);
for (const [path, source, contextHook, promotionHook] of [
  [
    'public/new-task.html',
    newTaskAuthoringSource,
    'newTaskGuidanceVisibleContext',
    'promoteNewTaskGuidanceRequirement',
  ],
  [
    'public/task-detail.html',
    taskDetailAuthoringSource,
    'editGuidanceVisibleContext',
    'promoteEditGuidanceRequirement',
  ],
] as const) {
  assert.match(
    source,
    new RegExp(`getVisibleContext:\\s*${contextHook}`),
    `${path} must supply scope-aware student-visible context to guidance warnings`,
  );
  assert.match(
    source,
    new RegExp(`onPromoteRequirement:\\s*${promotionHook}`),
    `${path} must expose an explicit promotion action`,
  );
  assert.match(
    source,
    /field\.value = existing \+ separator \+ requirement/,
    `${path} promotion must append without overwriting existing authoring text`,
  );
}
assert.match(
  newTaskAuthoringSource,
  /cleaned\.kind === 'question'[\s\S]{0,900}feedback-q-text[\s\S]{0,500}feedback-q-criteria/,
  'new-task guidance must resolve question-scoped visible text and criteria',
);
assert.match(
  newTaskAuthoringSource,
  /cleaned\.kind === 'part'[\s\S]{0,700}maths-part-text/,
  'new-task guidance must resolve part-scoped visible text',
);
assert.match(
  taskDetailAuthoringSource,
  /cleaned\.kind === 'question'[\s\S]{0,1000}edit-q-text[\s\S]{0,600}edit-q-criteria/,
  'task-detail guidance must resolve question-scoped visible text and criteria',
);
assert.match(
  taskDetailAuthoringSource,
  /cleaned\.kind === 'part'[\s\S]{0,700}edit-part-text/,
  'task-detail guidance must resolve part-scoped visible text',
);

// Attempts to direct the independent developmental rating never reach the
// model's guidance block.
const ratingDirective = compileFeedbackGuidance({
  version: 1,
  safe_to_mention: [{
    id: 'rating-directive',
    kind: 'context',
    text: 'Rate W2 as secure.',
    scope: { kind: 'task' },
  }],
  private_anchors: [],
});
assert.deepEqual(ratingDirective.ignoredSkillRatingIds, ['G1']);
assert.deepEqual(ratingDirective.ignoredAuthorityDirectiveIds, ['G1']);
assert.doesNotMatch(ratingDirective.prompt, /Rate W2 as secure/);
assert.match(
  ratingDirective.prompt,
  /cannot direct marks, bands, outcome judgements, developmental skill ratings or answer-writing/i,
);

for (const [text, expectedKind] of [
  ['Award Band 6 for this response.', 'mark_or_band'],
  ['Mark outcome O1 as met.', 'outcome_judgement'],
  ['Write the conclusion for the student.', 'answer_writing'],
] as const) {
  assert.equal(prohibitedFeedbackGuidanceDirective(text), expectedKind);
  const compiled = compileFeedbackGuidance({
    version: 1,
    safe_to_mention: [{
      id: expectedKind,
      kind: 'context',
      text,
      scope: { kind: 'task' },
    }],
    private_anchors: [],
  });
  assert.deepEqual(compiled.ignoredAuthorityDirectiveIds, ['G1']);
  assert.deepEqual(compiled.ignoredSkillRatingIds, []);
  assert.deepEqual(compiled.appliedItemIds, []);
  assert.doesNotMatch(compiled.prompt, new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(compiled.prompt, /cannot direct marks, bands, outcome judgements, developmental skill ratings or answer-writing/i);
}
assert.equal(
  prohibitedFeedbackGuidanceDirective('The accepted solution is x = 4.'),
  null,
  'a silent correctness anchor may contain a solution without asking the model to write it for the student',
);
assert.equal(
  prohibitedFeedbackGuidanceDirective('Watch for missing axis marks on the graph.'),
  null,
);

assert.equal(feedbackGuidanceHash(structured), feedbackGuidanceHash(structured));
assert.notEqual(
  feedbackGuidanceHash(structured),
  feedbackGuidanceHash({
    ...structured,
    safe_to_mention: [{
      ...structured.safe_to_mention[0],
      text: 'A changed priority.',
    }],
  }),
);
assert.match(feedbackGuidanceFingerprint(structured), /^v1:[a-f0-9]{64}$/);
assert.equal(feedbackGuidanceRequirementSource(), '');

const draft = 'The policy changed public confidence after the announcement.';
const taskSource = 'Explain one effect of the policy.';

function validFeedback(): GoldWrittenFeedback {
  return {
    feedback_version: 2,
    revision_progress: {
      is_revision: false,
      resolved: [],
      still_working: [],
    },
    anchored_strengths: [{
      evidence_quote: 'changed public confidence',
      why_it_works: 'This identifies a relevant effect of the policy.',
      keep_doing: 'Keep connecting each policy decision to its effect.',
    }],
    task_alignment: {
      status: 'met',
      summary: 'You identify and explain one effect of the policy.',
      evidence_quote: 'changed public confidence',
    },
    revision_actions: [{
      id: 'A1',
      priority: 1,
      summary: 'Clarify the link between the announcement and confidence.',
      anchor: {
        kind: 'quote',
        text: 'after the announcement',
      },
      diagnosis: 'The timing is clear, but the causal link is compressed.',
      why_it_matters: 'Explaining the link makes the stated effect easier to follow.',
      steps: ['Check which part of your explanation shows how the announcement changed confidence.'],
      self_check: 'Can a reader follow the cause and effect without filling in a gap?',
    }],
    criteria_alignment: [],
    overall: {
      summary: 'The effect is relevant and focused.',
      detail: 'Your next revision should make the cause-and-effect link more explicit.',
    },
    submission_check: 'Have you shown how the policy produced the effect you identified?',
    skill_assessment: [],
  };
}

// Private anchors are automatically added to the leak gate even when the
// caller does not duplicate them in hiddenText.
const leaked = validFeedback();
leaked.overall.detail =
  'Watch for the concealed lunar archive discrepancy before submitting.';
const privateLeakGuidance = {
  version: 1,
  items: [{
    id: 'private-leak',
    kind: 'private_anchor',
    scope: { kind: 'task' },
    text: 'Watch for the concealed lunar archive discrepancy.',
  }],
};
const leakResult = validateGoldWrittenFeedback(leaked, {
  draft,
  taskSource,
  feedbackGuidance: privateLeakGuidance,
});
assert.equal(leakResult.ok, false);
assert.match(leakResult.errors.join(' '), /overlaps teacher-only text/);
const legacyLeakResult = validateGoldWrittenFeedback(leaked, {
  draft,
  taskSource,
  feedbackGuidance: 'Watch for the concealed lunar archive discrepancy.',
});
assert.equal(legacyLeakResult.ok, false);
assert.match(legacyLeakResult.errors.join(' '), /overlaps teacher-only text/);

const unsupportedAppliedTrace = validFeedback();
unsupportedAppliedTrace.teacher_trace = {
  guidance: [{
    guidance_id: 'G1',
    status: 'applied',
    action_id: 'A1',
  }],
  outcomes: [],
};
const unsupportedAppliedResult = validateGoldWrittenFeedback(
  unsupportedAppliedTrace,
  {
    draft,
    taskSource,
    feedbackGuidance: {
      version: 1,
      safe_to_mention: [{
        id: 'invented-count',
        kind: 'priority',
        text: 'Include three recent Australian statistics.',
        scope: { kind: 'task' },
      }],
      private_anchors: [],
    },
  },
);
assert.equal(unsupportedAppliedResult.ok, false);
assert.match(
  unsupportedAppliedResult.errors.join(' '),
  /cannot mark unavailable G1 as applied/,
);

const guidedSkill = validFeedback();
guidedSkill.skill_assessment = [{
  dimension: 'W2',
  assessed: true,
  level: 'secure',
  note: 'Watch for the concealed lunar archive discrepancy.',
}];
const guidedSkillResult = validateGoldWrittenFeedback(guidedSkill, {
  draft,
  taskSource,
  feedbackGuidance: privateLeakGuidance,
});
assert.equal(guidedSkillResult.ok, false);
assert.match(
  guidedSkillResult.errors.join(' '),
  /skill_assessment must be independent/,
);

// A teacher note or syllabus outcome cannot become a missing requirement.
const guidanceOnlyRequirement = validFeedback();
guidanceOnlyRequirement.revision_actions[0].anchor = {
  kind: 'missing_requirement',
  text: 'Include three recent Australian statistics.',
};
const requirementContext: FeedbackQualityContext = {
  draft,
  taskSource,
  outcomesSource: 'Include three recent Australian statistics.',
  feedbackGuidance: {
    version: 1,
    safe_to_mention: [{
      id: 'statistics',
      kind: 'priority',
      text: 'Include three recent Australian statistics.',
      scope: { kind: 'task' },
    }],
    private_anchors: [],
  },
};
assert.equal(
  visibleFeedbackRequirementSource(requirementContext),
  taskSource,
);
const requirementResult = validateGoldWrittenFeedback(
  guidanceOnlyRequirement,
  requirementContext,
);
assert.equal(requirementResult.ok, false);
assert.match(
  requirementResult.errors.join(' '),
  /not grounded in the supplied task or visible criteria/,
);

// Existing string callers compile through the new limited-authority path.
const compatibilityPrompt = buildUserPrompt({
  taskDescription: taskSource,
  outcomes: ['Outcome X'],
  criteria: [],
  studentText: draft,
  teacherNotes: 'Watch for the concealed lunar archive discrepancy.',
});
assert.match(compatibilityPrompt, /PRIVATE TEACHER ANCHORS/);
assert.match(compatibilityPrompt, /G1 \(look_for\)/);
assert.doesNotMatch(compatibilityPrompt, /SAFE-TO-MENTION GUIDANCE/);
assert.doesNotMatch(compatibilityPrompt, /TEACHER NOTES \(specific things to look for\)/);

const shortCompatibilityPrompt = buildShortAnswerUser({
  taskDescription: taskSource,
  answer: draft,
  teacherNotes: 'Watch for the concealed lunar archive discrepancy.',
});
assert.match(shortCompatibilityPrompt, /PRIVATE TEACHER ANCHORS/);
assert.match(buildShortAnswerSystem(), /Rate skill_assessment independently/);

const mathsCompatibilityPrompt = buildMathsPerLineUserPrompt({
  question: 'Solve for x.',
  markingGuideline: null,
  workingLines: [{ math: '2x = 8' }],
  teacherNotes: 'Watch for the concealed lunar archive discrepancy.',
});
assert.match(mathsCompatibilityPrompt, /PRIVATE TEACHER ANCHORS/);
assert.match(buildMathsPerLineDiagnosticSystem(), /guidance is an advisory checking lens/i);
assert.match(buildMathsHolisticSystem(), /Rate skill_assessment independently/);

const traced = validFeedback();
traced.teacher_trace = {
  guidance: [{ guidance_id: 'G1', status: 'not_observed' }],
  outcomes: [],
};
assert.equal(validateGoldWrittenFeedback(traced, {
  draft,
  taskSource,
  feedbackGuidance: privateLeakGuidance,
}).ok, true);
const invalidTrace = validFeedback();
invalidTrace.teacher_trace = {
  guidance: [{ guidance_id: 'G99', status: 'applied' }],
  outcomes: [],
};
const invalidTraceResult = validateGoldWrittenFeedback(invalidTrace, {
  draft,
  taskSource,
  feedbackGuidance: privateLeakGuidance,
});
assert.equal(invalidTraceResult.ok, false);
assert.match(invalidTraceResult.errors.join(' '), /unknown id/);

const outcomeTrace = validFeedback();
outcomeTrace.teacher_trace = {
  guidance: [],
  outcomes: [{
    outcome_id: 'O1',
    task_relevance: 'direct',
    status: 'met',
    evidence_quote: 'changed public confidence',
  }],
};
assert.equal(validateGoldWrittenFeedback(outcomeTrace, {
  draft,
  taskSource,
  expectedOutcomeIds: ['O1'],
}).ok, true);

const missingOutcomeTrace = validFeedback();
missingOutcomeTrace.teacher_trace = { guidance: [], outcomes: [] };
const missingOutcomeResult = validateGoldWrittenFeedback(missingOutcomeTrace, {
  draft,
  taskSource,
  expectedOutcomeIds: ['O1'],
});
assert.equal(missingOutcomeResult.ok, false);
assert.match(missingOutcomeResult.errors.join(' '), /outcomes is missing O1/);

const inventedOutcomeTrace = validFeedback();
inventedOutcomeTrace.teacher_trace = {
  guidance: [],
  outcomes: [{
    outcome_id: 'O2',
    task_relevance: 'direct',
    status: 'not_yet',
  }],
};
const inventedOutcomeResult = validateGoldWrittenFeedback(inventedOutcomeTrace, {
  draft,
  taskSource,
  expectedOutcomeIds: ['O1'],
});
assert.equal(inventedOutcomeResult.ok, false);
assert.match(inventedOutcomeResult.errors.join(' '), /unknown id O2/);

const strippedInventedTrace = extractTeacherTrace({
  feedback_version: 2,
  teacher_trace: {
    guidance: [{ guidance_id: 'G1', status: 'applied' }],
    outcomes: [{
      outcome_id: 'O1',
      task_relevance: 'direct',
      status: 'not_yet',
    }],
  },
}, {
  guidanceIds: [],
  outcomeIds: [],
  draft,
});
assert.equal('teacher_trace' in strippedInventedTrace.studentValue, false);
assert.equal(strippedInventedTrace.trace, null);

console.log('feedback guidance checks passed');
