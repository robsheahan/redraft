import assert from 'node:assert/strict';
import {
  scanStudentFeedbackSafety,
  validateGoldShortFeedback,
  validateGoldWrittenFeedback,
  withCanonicalCriterionRequirements,
  withLegacyFeedbackFields,
  type GoldWrittenFeedback,
} from '../lib/feedback-quality.js';
import {
  acceptedInlineAnnotations,
  generateInlineSuggestions,
  validateAndResolve,
} from '../lib/generate-inline-suggestions.js';
import { generateQuestionFeedback } from '../lib/multi-question-feedback.js';

const draft = [
  'Family habits influence food choices because parents decide which foods are available at home.',
  'Advertising is another influence.',
].join(' ');

function validFeedback(): GoldWrittenFeedback {
  return {
    feedback_version: 2,
    revision_progress: {
      is_revision: false,
      resolved: [],
      still_working: [],
    },
    anchored_strengths: [{
      evidence_quote: 'parents decide which foods are available at home',
      why_it_works: 'This explains how family habits can change a young person’s choices.',
      keep_doing: 'Keep linking each influence to what changes in the diet.',
    }],
    task_alignment: {
      status: 'partly_met',
      summary: 'You explain the effect of family habits, but the second influence is only named.',
      evidence_quote: 'Advertising is another influence.',
    },
    revision_actions: [{
      id: 'A1',
      priority: 1,
      summary: 'Explain how advertising changes a young person’s food choices.',
      anchor: {
        kind: 'quote',
        text: 'Advertising is another influence.',
      },
      diagnosis: 'This sentence names the second influence without explaining its effect.',
      why_it_matters: 'The question asks you to explain how an influence can affect diet.',
      steps: [
        'Identify the choice or behaviour that advertising can change.',
        'Explain the link between that change and the person’s diet.',
      ],
      self_check: 'Can a reader see what changes and why, rather than only the name of the influence?',
      criterion_reference: 'Explain how one factor affects diet.',
    }],
    criteria_alignment: [{
      criterion_id: 'C1',
      requirement: 'Identify relevant influences and explain an effect on diet.',
      status: 'partly_met',
      evidence_quote: 'Advertising is another influence.',
      feedback: 'Both influences are named, but only family habits has a clear effect explained.',
    }],
    overall: {
      summary: 'The first explanation is clear; now give the second influence the same treatment.',
      detail: 'Your answer is focused and relevant. The main gap is that advertising is named but not connected to a change in food choice.',
    },
    submission_check: 'Have you shown what changes and why for every part the question asks you to explain?',
    skill_assessment: [],
  };
}

const valid = validFeedback();
const taskSource = 'Identify two factors and explain how one affects diet.';
const criteriaSource = 'C1. Identify relevant influences and explain an effect on diet.';
assert.deepEqual(validateGoldWrittenFeedback(valid, {
  draft,
  taskSource,
  criteriaExpected: true,
  criteriaSource,
  expectedCriterionIds: ['C1'],
}), {
  ok: true,
  errors: [],
});

const emptyWrittenRevision = validFeedback();
emptyWrittenRevision.revision_progress = {
  is_revision: true,
  resolved: [],
  still_working: [],
};
const emptyWrittenRevisionResult = validateGoldWrittenFeedback(emptyWrittenRevision, {
  draft,
  taskSource,
  criteriaExpected: true,
  criteriaSource,
  expectedCriterionIds: ['C1'],
  isRevision: true,
});
assert.equal(emptyWrittenRevisionResult.ok, false);
assert.match(
  emptyWrittenRevisionResult.errors.join(' '),
  /at least one resolved or still-working item/i,
);
assert.equal(validateGoldWrittenFeedback(emptyWrittenRevision, {
  draft,
  taskSource,
  criteriaExpected: true,
  criteriaSource,
  expectedCriterionIds: ['C1'],
}).ok, false, 'is_revision=true must require progress even without external draft context');

const completeWrittenRevision = validFeedback();
completeWrittenRevision.revision_progress = {
  is_revision: true,
  resolved: [
    'The family-habits explanation now links the food available at home to a change in diet.',
  ],
  still_working: [],
};
assert.equal(validateGoldWrittenFeedback(completeWrittenRevision, {
  draft,
  taskSource,
  criteriaExpected: true,
  criteriaSource,
  expectedCriterionIds: ['C1'],
  isRevision: true,
}).ok, true);

const renamedCriterion = withCanonicalCriterionRequirements({
  criteria_alignment: [{
    criterion_id: 'C1',
    requirement: 'Use three recent Australian statistics.',
    status: 'partly_met',
    feedback: 'A grounded diagnostic.',
  }],
}, criteriaSource);
assert.equal(
  renamedCriterion.criteria_alignment[0].requirement,
  'Identify relevant influences and explain an effect on diet.',
);

const fakeQuote = validFeedback();
fakeQuote.revision_actions[0].anchor.text = 'This wording is not in the draft.';
assert.equal(validateGoldWrittenFeedback(fakeQuote, { draft }).ok, false);

const inventedPraise = validFeedback();
inventedPraise.anchored_strengths[0].evidence_quote = 'A fabricated student sentence';
assert.equal(validateGoldWrittenFeedback(inventedPraise, { draft }).ok, false);

const generic = validFeedback();
generic.revision_actions[0].summary = 'Add more detail.';
assert.equal(validateGoldWrittenFeedback(generic, { draft }).ok, false);
const genericExtended = validFeedback();
genericExtended.revision_actions[0].summary = 'Develop your analysis further at this point.';
assert.equal(validateGoldWrittenFeedback(genericExtended, { draft }).ok, false);
const genericEverywhere = validFeedback();
genericEverywhere.task_alignment.summary = 'You partly answer the question.';
genericEverywhere.revision_actions[0] = {
  ...genericEverywhere.revision_actions[0],
  summary: 'Improve the second paragraph.',
  diagnosis: 'This could be stronger.',
  why_it_matters: 'It would improve your response.',
  steps: ['Add more detail.'],
  self_check: 'Is it better?',
};
genericEverywhere.overall = {
  summary: 'This is a reasonable start.',
  detail: 'There is room to improve.',
};
assert.equal(validateGoldWrittenFeedback(genericEverywhere, { draft, taskSource }).ok, false);
const genericTaskAlignment = validFeedback();
genericTaskAlignment.task_alignment.summary = 'This partly answers the question.';
assert.equal(validateGoldWrittenFeedback(genericTaskAlignment, { draft, taskSource }).ok, false);
const genericOverallDetail = validFeedback();
genericOverallDetail.overall.detail = 'The response has room to improve.';
assert.equal(validateGoldWrittenFeedback(genericOverallDetail, { draft, taskSource }).ok, false);

const scoreLeak = validFeedback();
scoreLeak.revision_actions[0].why_it_matters = 'This will get you another mark.';
assert.equal(validateGoldWrittenFeedback(scoreLeak, { draft }).ok, false);

const answerWriting = validFeedback();
answerWriting.revision_actions[0].steps = ['You could write a sentence like this to finish the answer.'];
assert.equal(validateGoldWrittenFeedback(answerWriting, { draft }).ok, false);

const copiedRequirementWithUnsafeSurfaceWords = validFeedback();
copiedRequirementWithUnsafeSurfaceWords.revision_actions[0].anchor = {
  kind: 'missing_requirement',
  text: 'State that one factor affects diet.',
};
copiedRequirementWithUnsafeSurfaceWords.criteria_alignment[0].requirement =
  'State that one factor affects diet.';
assert.equal(validateGoldWrittenFeedback(copiedRequirementWithUnsafeSurfaceWords, {
  draft,
  taskSource: 'State that one factor affects diet.',
  criteriaSource: 'C1. State that one factor affects diet.',
  criteriaExpected: true,
  expectedCriterionIds: ['C1'],
}).ok, true, 'copied task and canonical criterion wording are not model-authored answer writing');
assert.equal(validateGoldWrittenFeedback(copiedRequirementWithUnsafeSurfaceWords, {
  draft,
  taskSource: 'STATE   that one factor affects diet.',
  criteriaSource: 'C1. State that one factor affects diet.',
  criteriaExpected: true,
  expectedCriterionIds: ['C1'],
}).ok, true, 'case and whitespace differences must not turn copied requirements into model-authored prose');

const overloaded = validFeedback();
overloaded.overall.detail = Array.from(
  { length: 90 },
  (_, index) => `Distinct diagnostic observation ${index + 1} remains connected to the response.`,
).join(' ');
const overloadedResult = validateGoldWrittenFeedback(overloaded, {
  draft,
  taskSource,
  maxAuthoredWords: 120,
});
assert.equal(overloadedResult.ok, false);
assert.match(overloadedResult.errors.join(' '), /model-authored words/i);

assert.notEqual(scanStudentFeedbackSafety('State that advertising makes junk food seem appealing to young people.').length, 0);
assert.equal(
  scanStudentFeedbackSafety('Explain that link by checking the claim against the supplied source.').length,
  0,
);
assert.notEqual(scanStudentFeedbackSafety('This matches the 17–20 marks descriptor.').length, 0);
assert.notEqual(scanStudentFeedbackSafety('This is a five-mark response.').length, 0);
assert.notEqual(scanStudentFeedbackSafety('This is working at the highest performance level.').length, 0);
assert.notEqual(scanStudentFeedbackSafety('Your revised claim can be: advertising makes unhealthy food seem normal.').length, 0);
for (const unsafe of [
  'For your conclusion, advertising makes unhealthy food seem normal.',
  'A stronger claim is advertising makes unhealthy food seem normal.',
  'Try framing this as advertising makes unhealthy food seem normal.',
  'The missing example is the 2008 financial crisis.',
  'For example, the 2008 financial crisis shows the policy failed.',
]) {
  assert.notEqual(scanStudentFeedbackSafety(unsafe).length, 0, unsafe);
}

const inventedCriteria = validFeedback();
assert.equal(validateGoldWrittenFeedback(inventedCriteria, {
  draft,
  criteriaExpected: false,
}).ok, false);

const inventedRequirement = validFeedback();
inventedRequirement.revision_actions[0].anchor = {
  kind: 'missing_requirement',
  text: 'Include a current Australian statistic.',
};
assert.equal(validateGoldWrittenFeedback(inventedRequirement, {
  draft,
  taskSource: 'Identify two factors and explain how one affects diet.',
}).ok, false);
const unsafeParaphrasedRequirement = validFeedback();
unsafeParaphrasedRequirement.revision_actions[0].anchor = {
  kind: 'missing_requirement',
  text: 'State that advertising makes unhealthy food appealing to young people and affects their diet choices.',
};
const unsafeParaphrasedResult = validateGoldWrittenFeedback(unsafeParaphrasedRequirement, {
  draft,
  taskSource:
    'Identify two factors and explain how one affects diet. ' +
    'Explain how advertising affects diet and food choices among young people.',
  criteriaExpected: true,
  criteriaSource,
  expectedCriterionIds: ['C1'],
});
assert.equal(unsafeParaphrasedResult.ok, false);
assert.match(unsafeParaphrasedResult.errors.join(' '), /task-specific claim wording/i);
const inventedRequirementBehindQuote = validFeedback();
inventedRequirementBehindQuote.revision_actions[0].steps = [
  'Add the required three peer-reviewed Australian statistics.',
];
assert.equal(validateGoldWrittenFeedback(inventedRequirementBehindQuote, {
  draft,
  taskSource,
}).ok, false);
const groundedSpecificDirection = validFeedback();
groundedSpecificDirection.revision_actions[0].steps = [
  'Use one example from the task to check the influence you identified.',
];
assert.equal(validateGoldWrittenFeedback(groundedSpecificDirection, {
  draft,
  taskSource: `${taskSource} Use one example from the task.`,
  criteriaExpected: true,
  criteriaSource,
  expectedCriterionIds: ['C1'],
}).ok, true);

const bothMeansTwo = validFeedback();
bothMeansTwo.revision_actions[0].why_it_matters =
  'The criterion requires you to explain both influences, not leave them as two separate labels.';
assert.equal(validateGoldWrittenFeedback(bothMeansTwo, {
  draft,
  taskSource: 'Identify both influences and explain how each one affects diet.',
  criteriaExpected: true,
  criteriaSource,
  expectedCriterionIds: ['C1'],
}).ok, true, '“both” in the task must ground a diagnostic reference to two items');

const hiddenLeak = validFeedback();
hiddenLeak.overall.detail = 'Explains a sustained judgement using accurate specific evidence across every section.';
const hiddenText = 'Explains a sustained judgement using accurate specific evidence across every section of the response.';
assert.equal(validateGoldWrittenFeedback(hiddenLeak, { draft, hiddenText }).ok, false);
const distinctiveHiddenPhrase = 'compare socioeconomic determinants across population groups';
const distinctiveHiddenText =
  `Teacher note: ${distinctiveHiddenPhrase} before evaluating the proposed response.`;
const distinctiveHiddenLeak = validFeedback();
distinctiveHiddenLeak.overall.detail =
  `Next, ${distinctiveHiddenPhrase} and check that each comparison answers the task.`;
const distinctiveBaseline = validateGoldWrittenFeedback(distinctiveHiddenLeak, {
  draft,
  taskSource,
});
assert.equal(distinctiveBaseline.ok, true);
const distinctiveLeakResult = validateGoldWrittenFeedback(distinctiveHiddenLeak, {
  draft,
  taskSource,
  hiddenText: distinctiveHiddenText,
});
assert.equal(distinctiveLeakResult.ok, false);
assert.ok(
  distinctiveLeakResult.errors.some((error) => error.includes('teacher-only text')),
);
assert.ok(
  distinctiveLeakResult.errors.every((error) => !error.includes(distinctiveHiddenPhrase)),
  'private text must not be echoed into a repair instruction',
);
const embeddedSensitiveLeak = validFeedback();
embeddedSensitiveLeak.overall.detail = 'Suspected AI use.';
const embeddedSensitiveResult = validateGoldWrittenFeedback(embeddedSensitiveLeak, {
  draft,
  taskSource,
  hiddenText:
    'Private teacher note: suspected AI use in this response; parent contacted and follow-up required before grading.',
});
assert.equal(embeddedSensitiveResult.ok, false);
assert.ok(
  embeddedSensitiveResult.errors.every((error) => !/suspected ai use/i.test(error)),
  'an embedded private allegation must be blocked without echoing it',
);
const commonVocabulary = validFeedback();
commonVocabulary.overall.detail =
  'The opening uses strong evidence, while the next section needs a clearer link to the task.';
assert.equal(
  validateGoldWrittenFeedback(commonVocabulary, {
    draft,
    taskSource,
    hiddenText:
      'Private planning note: the opening uses strong evidence but the overall sequence is not yet settled.',
  }).ok,
  true,
  'an ordinary five-word pedagogical phrase inside a longer private note must not exhaust repair',
);
assert.equal(
  validateGoldWrittenFeedback(distinctiveHiddenLeak, {
    draft,
    taskSource: `${taskSource}\n${distinctiveHiddenPhrase}`,
    hiddenText: distinctiveHiddenText,
  }).ok,
  true,
  'teacher-only overlap already present in visible task text is not a leak',
);
for (const shortHiddenText of [
  'Suspected AI use',
  'Needs IEP support',
  'Ask about plagiarism',
  'Parent contacted',
]) {
  const shortHiddenLeak = validFeedback();
  shortHiddenLeak.overall.detail = shortHiddenText;
  assert.equal(
    validateGoldWrittenFeedback(shortHiddenLeak, { draft, taskSource, hiddenText: shortHiddenText }).ok,
    false,
    shortHiddenText,
  );
}

const repeated = validFeedback();
repeated.revision_actions.push({
  ...repeated.revision_actions[0],
  id: 'A2',
  priority: 2,
  summary: 'Explain the way advertising changes a young person’s choice.',
});
assert.equal(validateGoldWrittenFeedback(repeated, { draft }).ok, false);

const legacy = withLegacyFeedbackFields(valid);
assert.equal(legacy.top_priority.summary, valid.revision_actions[0].summary);
assert.equal(legacy.improvements.summary.length, 1);
assert.match(legacy.improvements.detail[0], /Advertising is another influence/);
assert.equal(legacy.criteria_feedback[0].status, 'partly_met');

const short = {
  feedback_version: 2 as const,
  revision_progress: valid.revision_progress,
  anchored_strengths: valid.anchored_strengths,
  task_alignment: valid.task_alignment,
  revision_actions: valid.revision_actions,
  criteria_alignment: [],
  submission_check: valid.submission_check,
};
assert.equal(validateGoldShortFeedback(short, {
  draft,
  taskSource,
  criteriaExpected: false,
  maxActions: 1,
  maxAuthoredWords: 130,
}).ok, true);
const shortWithCriteria = {
  ...short,
  criteria_alignment: valid.criteria_alignment,
};
assert.equal(validateGoldShortFeedback(shortWithCriteria, {
  draft,
  taskSource,
  criteriaSource,
  criteriaExpected: true,
  expectedCriterionIds: ['C1'],
  maxActions: 1,
}).ok, true);
const emptyShortRevision = {
  ...shortWithCriteria,
  revision_progress: {
    is_revision: true,
    resolved: [],
    still_working: [],
  },
};
assert.equal(validateGoldShortFeedback(emptyShortRevision, {
  draft,
  taskSource,
  criteriaSource,
  criteriaExpected: true,
  expectedCriterionIds: ['C1'],
  maxActions: 1,
  isRevision: true,
}).ok, false);
const tooManyShortActions = {
  ...short,
  revision_actions: [
    short.revision_actions[0],
    {
      ...short.revision_actions[0],
      id: 'A2',
      priority: 2,
      summary: 'Check a separate second issue in the response.',
      anchor: { kind: 'whole_response' as const, text: 'The ordering of the two ideas' },
      diagnosis: 'The ideas are presented without a clear sequence.',
    },
  ],
};
assert.equal(validateGoldShortFeedback(tooManyShortActions, { draft, maxActions: 1 }).ok, false);

const safeInline = validateAndResolve([{
  quote: 'Advertising is another influence.',
  occurrence: 1,
  category: 'depth',
  comment: 'You name the influence here; now check whether you have explained what it changes.',
  linked_improvement_index: 0,
}], draft, ['Explain what advertising changes and how this influence affects food choices.']);
assert.equal(safeInline.length, 1);

const unsafeInline = validateAndResolve([{
  quote: 'Advertising is another influence.',
  occurrence: 1,
  category: 'depth',
  comment: 'You could write a sentence like this to complete the answer.',
  linked_improvement_index: 0,
}], draft, ['Explain what advertising changes and how this influence affects food choices.']);
assert.equal(unsafeInline.length, 0);

const unlinkedIssue = validateAndResolve([{
  quote: 'Advertising is another influence.',
  occurrence: 1,
  category: 'depth',
  comment: 'You name the influence here without explaining what changes.',
}], draft, ['Explain what advertising changes and how this influence affects food choices.']);
assert.equal(unlinkedIssue.length, 0);
const unrelatedLinkedIssue = validateAndResolve([{
  quote: 'Advertising is another influence.',
  occurrence: 1,
  category: 'mechanics',
  comment: 'This sentence has a comma splice that needs correcting.',
  linked_improvement_index: 0,
}], draft, ['Explain what advertising changes and how this influence affects food choices.']);
assert.equal(
  unrelatedLinkedIssue.length,
  0,
  'an in-range action index must not legitimise an unrelated inline diagnosis',
);
const topicOverlapMechanics = validateAndResolve([{
  quote: 'Advertising is another influence.',
  occurrence: 1,
  category: 'mechanics',
  comment: 'Correct the punctuation after advertising so the food choices sentence reads cleanly.',
  linked_improvement_index: 0,
}], draft, ['Explain how advertising changes food choices and affects dietary behaviour.']);
assert.equal(
  topicOverlapMechanics.length,
  0,
  'shared topic words must not override an obvious category mismatch',
);
const contradictoryLinkedIssue = validateAndResolve([{
  quote: 'Advertising is another influence.',
  occurrence: 1,
  category: 'depth',
  comment: 'The causal explanation is already complete here; remove the relationship so this only describes the influence.',
  linked_improvement_index: 0,
}], draft, ['Explain the causal relationship showing how advertising affects food choices.']);
assert.equal(
  contradictoryLinkedIssue.length,
  0,
  'resolved/opposite advice must not be presented as an instance of an active action',
);
const reversedDirectionIssue = validateAndResolve([{
  quote: 'Advertising is another influence.',
  occurrence: 1,
  category: 'depth',
  comment: 'Remove the causal relationship so the response only names this influence.',
  linked_improvement_index: 0,
}], draft, ['Explain the causal relationship showing how advertising affects food choices.']);
assert.equal(
  reversedDirectionIssue.length,
  0,
  'a linked note must not reverse the direction of its accepted action',
);

const strengthDraft = 'Family habits influence food choices because parents decide which foods are available at home. Advertising is another influence with a clear focus.';
const cappedStrengths = validateAndResolve([
  {
    quote: 'Family habits influence food choices',
    occurrence: 1,
    category: 'strength',
    comment: 'This keeps the first factor explicit.',
  },
  {
    quote: 'parents decide which foods are available',
    occurrence: 1,
    category: 'strength',
    comment: 'This identifies the mechanism clearly.',
  },
  {
    quote: 'Advertising is another influence with a clear focus.',
    occurrence: 1,
    category: 'strength',
    comment: 'This introduces a second factor.',
  },
], strengthDraft, [], [
  'Family habits influence food choices',
  'parents decide which foods are available',
  'Advertising is another influence with a clear focus.',
], [
  'The first factor is explicit and relevant.',
  'This identifies the decision-making mechanism clearly.',
  'This introduces a second factor with clear focus.',
]);
assert.equal(cappedStrengths.length, 2);
const blockedUnplannedStrength = validateAndResolve([{
  quote: 'Advertising is another influence with a clear focus.',
  occurrence: 1,
  category: 'strength',
  comment: 'This introduces a second factor.',
}], strengthDraft, [], [], []);
assert.equal(blockedUnplannedStrength.length, 0);
const allowedPlannedStrength = validateAndResolve([{
  quote: 'Family habits influence food choices',
  occurrence: 1,
  category: 'strength',
  comment: 'This keeps the first factor explicit.',
}], strengthDraft, [], [
  'Family habits influence food choices because parents decide which foods are available at home.',
], [
  'This keeps the first factor explicit.',
]);
assert.equal(allowedPlannedStrength.length, 1);
const blockedDifferentStrength = validateAndResolve([{
  quote: 'Family habits influence food choices',
  occurrence: 1,
  category: 'strength',
  comment: 'This sentence has flawless rhythm and grammar.',
}], strengthDraft, [], [
  'Family habits influence food choices because parents decide which foods are available at home.',
], [
  'This uses relevant evidence to explain the influence on food choices.',
]);
assert.equal(
  blockedDifferentStrength.length,
  0,
  'an approved quote must not legitimise praise for a different feature',
);
const blockedGenericStrengthOverlap = validateAndResolve([{
  quote: 'Family habits influence food choices',
  occurrence: 1,
  category: 'strength',
  comment: 'Keep the flawless rhythm and grammar in this phrase.',
}], strengthDraft, [], [
  'Family habits influence food choices because parents decide which foods are available at home.',
], [
  'This clearly explains how family habits affect food choices. Keep this causal link.',
]);
assert.equal(
  blockedGenericStrengthOverlap.length,
  0,
  'a generic shared word such as “keep” must not legitimise unsupported praise',
);
const blockedExpandedStrengthClaim = validateAndResolve([{
  quote: 'Family habits influence food choices',
  occurrence: 1,
  category: 'strength',
  comment: 'This phrase evaluates three competing causal mechanisms in sophisticated depth.',
}], strengthDraft, [], [
  'Family habits influence food choices because parents decide which foods are available at home.',
], [
  'This clearly explains how family habits affect food choices. Keep this causal link.',
]);
assert.equal(
  blockedExpandedStrengthClaim.length,
  0,
  'an accepted causal explanation must not legitimise a new evaluation claim',
);

const tooShortQuote = validateAndResolve([{
  quote: 'Advertising is',
  occurrence: 1,
  category: 'depth',
  comment: 'Explain the relationship at this point.',
}], draft, []);
assert.equal(tooShortQuote.length, 0);

const inlineInput = {
  taskDescription: taskSource,
  studentText: draft,
  holisticImprovements: valid.revision_actions.map((item) => item.summary),
  strengthEvidenceQuotes: valid.anchored_strengths.map((item) => item.evidence_quote),
  strengthPlanTexts: valid.anchored_strengths.map((item) =>
    `${item.why_it_works} ${item.keep_doing}`
  ),
};
function inlineToolResponse(items: unknown[]) {
  return {
    content: [{
      type: 'tool_use',
      id: 'inline-test',
      name: 'provide_inline_suggestions',
      input: { inline_suggestions: items },
    }],
    stop_reason: 'tool_use',
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
  };
}

let failedInlineCalls = 0;
const failedInlineClient: any = {
  messages: {
    create: async () => {
      failedInlineCalls++;
      const error: any = new Error('forced inline provider failure');
      error.status = 500;
      throw error;
    },
  },
};
const failedInline = await generateInlineSuggestions(failedInlineClient, inlineInput);
assert.equal(failedInline.ok, false);
assert.equal(failedInlineCalls, 2);
assert.equal(acceptedInlineAnnotations(failedInline), null);

let recoveredInlineCalls = 0;
const recoveredInlineClient: any = {
  messages: {
    create: async () => {
      recoveredInlineCalls++;
      if (recoveredInlineCalls === 1) {
        const error: any = new Error('one transient inline failure');
        error.status = 500;
        throw error;
      }
      return inlineToolResponse([]);
    },
  },
};
const recoveredInline = await generateInlineSuggestions(recoveredInlineClient, inlineInput);
assert.equal(recoveredInline.ok, true);
assert.deepEqual(recoveredInline.annotations, []);
assert.equal(recoveredInlineCalls, 2);
assert.deepEqual(acceptedInlineAnnotations(recoveredInline), []);

let emptyInlineCalls = 0;
const emptyInlineClient: any = {
  messages: {
    create: async () => {
      emptyInlineCalls++;
      return inlineToolResponse([]);
    },
  },
};
const emptyInline = await generateInlineSuggestions(emptyInlineClient, inlineInput);
assert.equal(emptyInline.ok, true);
assert.deepEqual(emptyInline.annotations, []);
assert.equal(emptyInlineCalls, 1);
assert.deepEqual(acceptedInlineAnnotations(emptyInline), []);

let invalidInlineCalls = 0;
const invalidInlineClient: any = {
  messages: {
    create: async () => {
      invalidInlineCalls++;
      return inlineToolResponse([{
        quote: 'Advertising is',
        occurrence: 1,
        category: 'depth',
        comment: 'Add more detail.',
        linked_improvement_index: 0,
      }]);
    },
  },
};
const invalidInline = await generateInlineSuggestions(invalidInlineClient, inlineInput);
assert.equal(invalidInline.ok, false);
assert.equal(invalidInlineCalls, 2);
assert.equal(acceptedInlineAnnotations(invalidInline), null);

function providerToolResponse(name: string, input: unknown) {
  return {
    content: [{
      type: 'tool_use',
      id: `${name}-test`,
      name,
      input,
    }],
    stop_reason: 'tool_use',
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
  };
}

const extendedHolistic = validFeedback();
extendedHolistic.criteria_alignment = [];
const extendedQuestion = {
  id: 'extended-1',
  type: 'text' as const,
  text: taskSource,
  marks: 8,
  attachments: [],
};
const extendedOpts = {
  question: extendedQuestion,
  answerText: draft,
  course: 'PDHPE',
  discipline: 'PDHPE',
  yearLevel: 8,
  outcomes: [],
  teacherNotes: null,
  taskType: 'Extended written response',
  holisticSystem: 'test holistic system',
  readiness: [],
};

let failedExtendedInlineCalls = 0;
const failedExtendedClient: any = {
  messages: {
    create: async (request: any) => {
      const toolName = request?.tools?.[0]?.name;
      if (toolName === 'provide_feedback') {
        return providerToolResponse(toolName, structuredClone(extendedHolistic));
      }
      if (toolName === 'provide_inline_suggestions') {
        failedExtendedInlineCalls++;
        const error: any = new Error('forced extended inline provider failure');
        error.status = 500;
        throw error;
      }
      throw new Error(`Unexpected tool in extended feedback test: ${String(toolName)}`);
    },
  },
};
const failedExtended = await generateQuestionFeedback({
  ...extendedOpts,
  client: failedExtendedClient,
});
assert.equal(failedExtended.depth, 'extended');
assert.equal(failedExtended.ok, false);
assert.equal(failedExtendedInlineCalls, 2);

let emptyExtendedInlineCalls = 0;
const emptyExtendedClient: any = {
  messages: {
    create: async (request: any) => {
      const toolName = request?.tools?.[0]?.name;
      if (toolName === 'provide_feedback') {
        return providerToolResponse(toolName, structuredClone(extendedHolistic));
      }
      if (toolName === 'provide_inline_suggestions') {
        emptyExtendedInlineCalls++;
        return providerToolResponse(toolName, { inline_suggestions: [] });
      }
      throw new Error(`Unexpected tool in extended feedback test: ${String(toolName)}`);
    },
  },
};
const emptyExtended = await generateQuestionFeedback({
  ...extendedOpts,
  client: emptyExtendedClient,
});
assert.equal(emptyExtended.ok, true);
assert.deepEqual(emptyExtended.inline_suggestions, []);
assert.equal(emptyExtendedInlineCalls, 1);

console.log('Feedback quality gates passed.');
