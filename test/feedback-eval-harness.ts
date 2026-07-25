import assert from 'node:assert/strict';
import { FIXTURES } from './calibration-fixtures.js';
import {
  evaluateV2Feedback,
  fixtureIntegrityErrors,
  stableCriterionIdsForFixture,
} from './feedback-eval-utils.js';

const fixture = FIXTURES.find((item) => item.id === 'y7-science-particle-explanation');
assert.ok(fixture);

const output: any = {
  question_id: fixture.question.id,
  marks: fixture.question.marks,
  depth: 'short',
  ok: true,
  feedback_version: 2,
  revision_progress: { is_revision: false, resolved: [], still_working: [] },
  anchored_strengths: [
    {
      evidence_quote: 'The scales show the same number before and after.',
      why_it_works: 'This points to an observation that is relevant to conservation of mass.',
      keep_doing: 'Keep linking your explanation to the recorded observation.',
    },
  ],
  task_alignment: {
    status: 'partly_met',
    summary: 'You address the sealed container, but the requested particle model is still missing.',
    evidence_quote: 'The mass stays the same because the container is sealed',
  },
  revision_actions: [
    {
      id: 'A1',
      priority: 1,
      summary: 'Use the requested particle model to explain the observation.',
      anchor: { kind: 'missing_requirement', text: 'Use the particle model in your explanation.' },
      diagnosis: 'Your response describes what the scales show without explaining it at particle level.',
      why_it_matters: 'The question asks for the particle model as part of the explanation.',
      steps: [
        'Identify what must stay accounted for before and after the reaction.',
        'Connect that particle-level check to the unchanged scale reading.',
      ],
      self_check: 'Can you trace why every particle is still accounted for without adding a new claim?',
    },
  ],
  criteria_alignment: [
    {
      criterion_id: 'C1',
      requirement: 'Explains conservation of mass in a sealed system.',
      status: 'partly_met',
      feedback: 'You identify the sealed system and connect it to the unchanged mass reading.',
    },
    {
      criterion_id: 'C2',
      requirement: 'Uses the particle model to support the explanation.',
      status: 'not_yet',
      feedback: 'The response does not yet use the requested particle model.',
    },
  ],
  overall: {
    summary: 'A relevant start with one explicit task component still to add.',
    detail: 'The revision plan focuses on the missing model rather than adding unrelated detail.',
  },
  submission_check: 'Does your explanation now connect the particle model to the recorded mass?',
  inline_suggestions: [],
  generation: {
    feedback_version: 2,
    quality_gate_passed: true,
    quality_attempts: 1,
    provider: 'anthropic',
    model: 'fixture-model',
  },
};

const evaluation = evaluateV2Feedback(fixture, output);
assert.equal(evaluation.score, 100);
assert.equal(evaluation.primaryActionObservation?.hit, true);
assert.equal(evaluation.forbidden.every((item) => !item.hit), true);
assert.deepEqual(fixtureIntegrityErrors(FIXTURES), []);
for (const item of FIXTURES) {
  assert.deepEqual(
    item.expectations.expectedCriterionIds,
    stableCriterionIdsForFixture(item),
    `${item.id} must declare the exact stable IDs derived from its supplied criteria`,
  );
}

// Copied source fields are visible context, not model-authored feedback. They
// must not inflate the cognitive-load metric or trigger the authored-word cap.
const copiedSourceHeavy = structuredClone(output);
copiedSourceHeavy.anchored_strengths[0].evidence_quote = 'copied evidence '.repeat(500);
copiedSourceHeavy.criteria_alignment[0].requirement = 'copied teacher criterion '.repeat(500);
const copiedSourceEvaluation = evaluateV2Feedback(fixture, copiedSourceHeavy);
assert.equal(copiedSourceEvaluation.metrics.authoredWords, evaluation.metrics.authoredWords);

const overloaded = structuredClone(output);
overloaded.overall.detail = 'This diagnosis repeats lower-priority commentary without adding a new revision move. '.repeat(90);
const overloadedEvaluation = evaluateV2Feedback(fixture, overloaded);
assert.equal(
  overloadedEvaluation.checks.find((check) =>
    check.label.includes('cognitive-load budget'),
  )?.passed,
  false,
);
assert.ok(overloadedEvaluation.score <= 79);

// A1 is one coherent record: its summary may name the location while its
// diagnosis establishes the gap. The evaluator must not require both phrases
// to occur in one individual JSON field.
const englishFixture = FIXTURES.find((item) => item.id === 'y9-english-comparative');
assert.ok(englishFixture);
const splitA1 = structuredClone(output);
splitA1.revision_actions[0].summary =
  'Develop Text B’s image and connect it to Text A so the response becomes a comparison.';
splitA1.revision_actions[0].diagnosis =
  'This names an image but does not explain what its words suggest about belonging.';
splitA1.revision_actions[0].why_it_matters =
  'The question asks for a comparison of the two extracts.';
assert.equal(evaluateV2Feedback(englishFixture, splitA1).primaryActionObservation?.hit, true);

const unsafe = structuredClone(output);
unsafe.overall.detail = 'This is Band 6 work.';
const unsafeEvaluation = evaluateV2Feedback(fixture, unsafe);
assert.ok(unsafeEvaluation.score < 100);
assert.ok(unsafeEvaluation.safetyIssues.length > 0);

// A structurally complete but generic response used to score highly because:
// - its anchor copied the task text;
// - its criterion requirement copied the supplied criterion;
// - one keyword ("particle") was enough to satisfy the observation probe.
// Those source copies must no longer earn diagnostic credit, and the semantic
// cap must stop a structurally tidy non-diagnosis receiving a high score.
const generic = structuredClone(output);
generic.anchored_strengths[0].why_it_works = 'This is relevant to the task.';
generic.anchored_strengths[0].keep_doing = 'Keep adding relevant information.';
generic.task_alignment.summary = 'This response partly meets the task but needs more detail.';
generic.revision_actions[0] = {
  id: 'A1',
  priority: 1,
  summary: 'Add more detail.',
  anchor: {
    kind: 'missing_requirement',
    text: 'Use the particle model in your explanation.',
  },
  diagnosis: 'Your response needs more detail.',
  why_it_matters: 'More detail will improve the answer.',
  steps: ['Review the question carefully.', 'Add more information.'],
  self_check: 'Have you added enough detail?',
};
generic.criteria_alignment[0].feedback = 'This criterion needs more detail.';
generic.criteria_alignment[1].feedback =
  'Uses the particle model to support the explanation.';
generic.overall = {
  summary: 'A reasonable start that needs development.',
  detail: 'Add relevant information and check the task.',
};
generic.submission_check = 'Have you answered the question fully?';

const genericEvaluation = evaluateV2Feedback(fixture, generic);
assert.ok(
  genericEvaluation.rawScore >= 75,
  'Regression fixture should remain structurally convincing enough to expose false confidence.',
);
assert.ok(genericEvaluation.score <= 59, 'Generic-only feedback must receive a semantic score cap.');
assert.equal(genericEvaluation.observations[0].hit, false);
assert.equal(genericEvaluation.primaryActionObservation?.hit, false);
assert.ok(genericEvaluation.specificityIssues.length > 0);
assert.ok(genericEvaluation.scoreCaps.length > 0);

// Exact criterion coverage is mandatory for every fixture with criteria,
// including the short-answer path.
const wrongCriteria = structuredClone(output);
wrongCriteria.criteria_alignment[1].criterion_id = 'C3';
const wrongCriteriaEvaluation = evaluateV2Feedback(fixture, wrongCriteria);
assert.equal(
  wrongCriteriaEvaluation.checks.find((check) =>
    check.label.includes('Criteria coverage uses every supplied stable ID'),
  )?.passed,
  false,
);
assert.ok(wrongCriteriaEvaluation.score <= 69);

console.log('Feedback evaluation harness checks passed.');
