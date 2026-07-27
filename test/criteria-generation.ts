import assert from 'node:assert/strict';
import {
  buildCriteriaSystemPrompt,
  buildCriteriaUserPrompt,
  inferCriteriaKind,
  normaliseOutcomeReferences,
  reuseGeneratedCriteriaIfUnchanged,
  validateCriteriaGenerationInput,
  validateGeneratedCriteria,
  type GeneratedCriteriaCandidate,
} from '../lib/criteria-generation.js';
import {
  buildMarkingGuidelineSystemPrompt,
  formatMarkingGuideline,
  inferMathsStage,
  validateMarkingGuidelineCandidate,
  validateMarkingGuidelineInput,
  type MarkingGuidelineCandidate,
} from '../lib/marking-guideline-generation.js';

function unwrap<T>(result: { ok: true; value: T } | { ok: false; error: string }): T {
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

// ── Request validation and task-appropriate rubric selection ────────────────

const oneMarkInput = unwrap(validateCriteriaGenerationInput({
  title: 'Source identification',
  question: 'Identify one feature of the source.',
  course: 'Modern History',
  total_marks: '1',
  outcomes: ['MH12-3'],
}));
assert.equal(oneMarkInput.totalMarks, 1);
assert.equal(oneMarkInput.outcomes[0].id, 'MH12-3');
assert.equal(oneMarkInput.outcomes[0].resolved, false);

assert.equal(inferCriteriaKind(1, oneMarkInput.question), 'success_criteria');
assert.equal(inferCriteriaKind(7, 'Explain the cause.'), 'success_criteria');
assert.equal(inferCriteriaKind(8, 'List the relevant features.'), 'success_criteria');
assert.equal(inferCriteriaKind(8, 'Analyse how the source represents change.'), 'analytic_criteria');
assert.equal(inferCriteriaKind(12, 'Complete the response.'), 'analytic_criteria');

const fractionalMarks = validateCriteriaGenerationInput({
  title: 'Invalid',
  question: 'Respond.',
  total_marks: 2.5,
});
assert.equal(fractionalMarks.ok, false);
if (!fractionalMarks.ok) assert.match(fractionalMarks.error, /whole number/i);

const longQuestion = validateCriteriaGenerationInput({
  title: 'Invalid',
  question: 'x'.repeat(5001),
  total_marks: 2,
});
assert.equal(longQuestion.ok, false);
if (!longQuestion.ok) assert.match(longQuestion.error, /5,000 characters/i);

const tooManyOutcomes = normaliseOutcomeReferences(
  Array.from({ length: 13 }, (_, index) => `OUTCOME-${index + 1}`),
);
assert.equal(tooManyOutcomes.ok, false);

const normalisedOutcomes = unwrap(normaliseOutcomeReferences([
  {
    id: 'nesa:pd12-1',
    code: 'PDHPE12-1',
    descriptor: 'Analyses health determinants and their influence on population groups.',
    syllabus: { version: '2025' },
  },
  'PDHPE12-2',
  {
    id: 'nesa:pd12-1',
    code: 'PDHPE12-1',
    descriptor: 'Analyses health determinants and their influence on population groups.',
    syllabus: { version: '2025' },
  },
]));
assert.equal(normalisedOutcomes.length, 2);
assert.equal(normalisedOutcomes[0].id, 'nesa:pd12-1');
assert.equal(normalisedOutcomes[0].resolved, true);
assert.equal(normalisedOutcomes[0].syllabusVersion, '2025');
assert.equal(normalisedOutcomes[1].resolved, false);

// ── Structured written criteria validation and deterministic formatting ─────

const oneMarkCandidate: GeneratedCriteriaCandidate = {
  schema_version: 1,
  rubric_kind: 'success_criteria',
  task_requirements: [{
    id: 'R1',
    text: 'Identify one feature visible in the supplied source.',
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
const oneMarkCriteria = validateGeneratedCriteria(
  oneMarkCandidate,
  'success_criteria',
  1,
  oneMarkInput.outcomes,
  oneMarkInput.question,
);
assert.equal(
  oneMarkCriteria.criteria_text,
  'Relevant source feature (1 mark)\n- Identifies one feature that is visible in the supplied source.',
);
assert.deepEqual(oneMarkCriteria.criteria_structured.criteria?.[0], {
  id: 'C1',
  name: 'Relevant source feature',
  range: '1',
  details: ['Identifies one feature that is visible in the supplied source.'],
  task_requirement_references: ['R1'],
  outcome_references: [],
});
assert.equal(oneMarkCriteria.criteria_structured.generation.rubric_kind, 'success_criteria');
assert.deepEqual(oneMarkCriteria.criteria_structured.generation.task_coverage[0].criterion_ids, ['C1']);
assert.equal(oneMarkCriteria.criteria_structured.generation.outcome_coverage[0].status, 'unresolved');
assert.ok(reuseGeneratedCriteriaIfUnchanged({
  criteriaGeneration: oneMarkCandidate,
  criteriaText: `${oneMarkCriteria.criteria_text}\r\n`,
  expectedKind: 'success_criteria',
  totalMarks: 1,
  outcomes: oneMarkInput.outcomes,
  question: oneMarkInput.question,
}));
assert.equal(reuseGeneratedCriteriaIfUnchanged({
  criteriaGeneration: oneMarkCandidate,
  criteriaText: `${oneMarkCriteria.criteria_text}\n- Teacher edit`,
  expectedKind: 'success_criteria',
  totalMarks: 1,
  outcomes: oneMarkInput.outcomes,
  question: oneMarkInput.question,
}), null);

// Every low-mark case the audit called out must be representable without
// inventing an impossible five-band ladder.
for (let marks = 1; marks <= 5; marks += 1) {
  const question = 'Explain how one source feature supports the conclusion.';
  const candidate: GeneratedCriteriaCandidate = {
    schema_version: 1,
    rubric_kind: 'success_criteria',
    task_requirements: [{
      id: 'R1',
      text: 'Explain how one source feature supports the conclusion.',
    }],
    criteria: [{
      id: 'C1',
      name: 'Task-specific explanation',
      max_marks: marks,
      descriptors: [
        'Explains the connection between the selected source feature and the stated conclusion.',
      ],
      task_requirement_references: ['R1'],
      outcome_references: [],
    }],
  };
  const validated = validateGeneratedCriteria(
    candidate,
    'success_criteria',
    marks,
    [],
    question,
  );
  assert.equal(validated.criteria_structured.criteria?.length, 1);
  assert.equal(validated.criteria_structured.criteria?.[0]?.range, String(marks));
  assert.doesNotMatch(validated.criteria_text, /\b(?:grade|band)\b|%/i);
}

const analyticInput = unwrap(validateCriteriaGenerationInput({
  title: 'Health determinants extended response',
  question: 'Analyse how socioeconomic determinants influence health outcomes for two population groups.',
  course: 'Health and Movement Science',
  total_marks: 10,
  outcomes: [
    {
      id: 'nesa:hms12-1',
      code: 'HMS12-1',
      descriptor: 'Analyses influences on the health of individuals and communities.',
    },
    'HMS12-9',
  ],
}));
const analyticCandidate: GeneratedCriteriaCandidate = {
  schema_version: 1,
  rubric_kind: 'analytic_criteria',
  task_requirements: [
    { id: 'R1', text: 'Analyse how socioeconomic determinants influence health outcomes.' },
    { id: 'R2', text: 'Address two population groups.' },
  ],
  criteria: [
    {
      id: 'C1',
      name: 'Analysis of socioeconomic influence',
      max_marks: 4,
      descriptors: [
        'Explains causal links between socioeconomic conditions and the identified health outcomes.',
        'Develops analysis rather than listing isolated determinants or effects.',
      ],
      task_requirement_references: ['R1'],
      outcome_references: ['nesa:hms12-1'],
    },
    {
      id: 'C2',
      name: 'Comparison of population groups',
      max_marks: 3,
      descriptors: [
        'Examines two population groups using relevant similarities and differences.',
        'Connects each comparison directly to the health outcomes named in the response.',
      ],
      task_requirement_references: ['R1', 'R2'],
      outcome_references: ['nesa:hms12-1'],
    },
    {
      id: 'C3',
      name: 'Selection and use of evidence',
      max_marks: 3,
      descriptors: [
        'Selects relevant evidence that supports the stated causal relationships.',
        'Integrates evidence into the reasoning instead of presenting it as an isolated fact.',
      ],
      task_requirement_references: ['R1'],
      outcome_references: [],
    },
  ],
};
const analyticCriteria = validateGeneratedCriteria(
  analyticCandidate,
  'analytic_criteria',
  10,
  analyticInput.outcomes,
  analyticInput.question,
);
assert.equal(analyticCriteria.criteria_structured.generation.outcome_coverage[0].status, 'aligned');
assert.deepEqual(
  analyticCriteria.criteria_structured.generation.outcome_coverage[0].criterion_ids,
  ['C1', 'C2'],
);
assert.deepEqual(
  analyticCriteria.criteria_structured.generation.task_coverage[1].criterion_ids,
  ['C2'],
);
assert.equal(analyticCriteria.criteria_structured.generation.outcome_coverage[1].status, 'unresolved');
assert.doesNotMatch(analyticCriteria.criteria_text, /\b(?:grade|band)\b|%/i);

const inventedTaskRequirement = clone(analyticCandidate);
inventedTaskRequirement.task_requirements[1].text =
  'Include three recent Australian statistics.';
assert.throws(
  () => validateGeneratedCriteria(
    inventedTaskRequirement,
    'analytic_criteria',
    10,
    analyticInput.outcomes,
    analyticInput.question,
  ),
  /R2 is not grounded in the published task question/i,
);

const omittedExplicitQuantity = clone(analyticCandidate);
omittedExplicitQuantity.task_requirements[1].text = 'Address the population groups.';
assert.throws(
  () => validateGeneratedCriteria(
    omittedExplicitQuantity,
    'analytic_criteria',
    10,
    analyticInput.outcomes,
    analyticInput.question,
  ),
  /omit the explicit quantity 2/i,
);

const badTotal = clone(analyticCandidate);
badTotal.criteria[2].max_marks = 2;
assert.throws(
  () => validateGeneratedCriteria(badTotal, 'analytic_criteria', 10, analyticInput.outcomes),
  /allocations total 9/i,
);

const badBandLanguage = clone(analyticCandidate);
badBandLanguage.criteria[0].descriptors[0] = 'Performs at Grade A according to the supplied task requirements.';
assert.throws(
  () => validateGeneratedCriteria(badBandLanguage, 'analytic_criteria', 10, analyticInput.outcomes),
  /band language/i,
);

const badOutcomeReference = clone(analyticCandidate);
badOutcomeReference.criteria[0].outcome_references = ['HMS12-9'];
assert.throws(
  () => validateGeneratedCriteria(badOutcomeReference, 'analytic_criteria', 10, analyticInput.outcomes),
  /unknown or unresolved outcome/i,
);

const uncoveredTaskRequirement = clone(analyticCandidate);
uncoveredTaskRequirement.criteria[1].task_requirement_references = ['R1'];
assert.throws(
  () => validateGeneratedCriteria(uncoveredTaskRequirement, 'analytic_criteria', 10, analyticInput.outcomes),
  /task requirements are not covered: R2/i,
);

const badId = clone(analyticCandidate);
badId.criteria[1].id = 'C3';
assert.throws(
  () => validateGeneratedCriteria(badId, 'analytic_criteria', 10, analyticInput.outcomes),
  /sequential from C1/i,
);

const badDescriptorCount = clone(analyticCandidate);
badDescriptorCount.criteria[1].descriptors = ['Makes a task-specific comparison between both selected population groups.'];
assert.throws(
  () => validateGeneratedCriteria(badDescriptorCount, 'analytic_criteria', 10, analyticInput.outcomes),
  /2 to 3 descriptors/i,
);

const criteriaSystemPrompt = buildCriteriaSystemPrompt({
  course: 'Modern History',
  discipline: 'HSIE',
  totalMarks: 15,
  kind: 'analytic_criteria',
});
assert.doesNotMatch(criteriaSystemPrompt, /90%|75%|50%|20%/);
assert.match(criteriaSystemPrompt, /Do not use A–E grades/);
const criteriaUserPrompt = buildCriteriaUserPrompt(analyticInput, 'analytic_criteria');
assert.match(criteriaUserPrompt, /outcome_id="nesa:hms12-1"/);
assert.match(criteriaUserPrompt, /UNRESOLVED CODE/);

// ── Mathematics stage inference and strict ladder validation ────────────────

assert.equal(inferMathsStage(['Outcome MA4-ALG-C-01: applies algebra'], null), 4);
assert.equal(inferMathsStage(['MA5-NUM-C-01'], null), 5);
assert.equal(inferMathsStage(['MS12-4'], null), 6);
assert.equal(inferMathsStage(['ME11-2'], null), 6);
assert.equal(inferMathsStage(['MEX12-3'], null), 6);
assert.equal(inferMathsStage(['MST-12-S1-01'], null), 6);
assert.equal(inferMathsStage([], 'Year 10 Mathematics'), 5);
assert.equal(inferMathsStage([], 'Mathematics Standard 2'), 6);

const oversizedMathsTask = validateMarkingGuidelineInput({
  title: 'Whole examination',
  question: 'Complete every question.',
  total_marks: 21,
});
assert.equal(oversizedMathsTask.ok, false);
if (!oversizedMathsTask.ok) assert.match(oversizedMathsTask.error, /each question or part separately/i);

const threeMarkLadder: MarkingGuidelineCandidate = {
  schema_version: 1,
  lines: [
    { marks: 3, criterion: 'Provides correct solution using a valid algebraic method' },
    { marks: 2, criterion: 'Finds the required substitution and simplifies the resulting expression' },
    { marks: 1, criterion: 'Substitutes the given value into the correct relationship' },
  ],
};
const validatedLadder = validateMarkingGuidelineCandidate(threeMarkLadder, 3, 6);
assert.equal(
  validatedLadder.text,
  [
    'Provides correct solution using a valid algebraic method (3 marks)',
    'Finds the required substitution and simplifies the resulting expression, or equivalent merit (2 marks)',
    'Substitutes the given value into the correct relationship, or equivalent merit (1 mark)',
  ].join('\n'),
);
assert.equal(
  formatMarkingGuideline(threeMarkLadder.lines, 5).includes('equivalent merit'),
  false,
);

const oneMarkLadder = validateMarkingGuidelineCandidate({
  schema_version: 1,
  lines: [{ marks: 1, criterion: 'Provides correct answer for the stated calculation' }],
}, 1, 4);
assert.equal(oneMarkLadder.text, 'Provides correct answer for the stated calculation (1 mark)');

const wrongLadderMarks = clone(threeMarkLadder);
wrongLadderMarks.lines[1].marks = 1;
assert.throws(
  () => validateMarkingGuidelineCandidate(wrongLadderMarks, 3, 6),
  /line 2 must be worth 2/i,
);

const missingLadderLine = clone(threeMarkLadder);
missingLadderLine.lines.pop();
assert.throws(
  () => validateMarkingGuidelineCandidate(missingLadderLine, 3, 6),
  /exactly 3 lines required/i,
);

const preformattedLadder = clone(threeMarkLadder);
preformattedLadder.lines[1].criterion = 'Finds the derivative, or equivalent merit (2 marks)';
assert.throws(
  () => validateMarkingGuidelineCandidate(preformattedLadder, 3, 6),
  /unsupported formatting/i,
);

const vagueMilestone = clone(threeMarkLadder);
vagueMilestone.lines[1].criterion = 'Some progress towards the answer';
assert.throws(
  () => validateMarkingGuidelineCandidate(vagueMilestone, 3, 6),
  /concrete milestone verb/i,
);

const mathsSystemPrompt = buildMarkingGuidelineSystemPrompt({
  course: 'Mathematics Advanced',
  totalMarks: 4,
  stage: 6,
});
assert.match(mathsSystemPrompt, /marks must be exactly: 4, 3, 2, 1/);
assert.match(mathsSystemPrompt, /Do not reproduce calculations/);

console.log('Criteria generation tests passed.');
