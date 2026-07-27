import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {
  buildOutcomePromptContext,
  formatOutcomesForPrompt,
  inferCourseFamily,
  inferOutcomeCourseFamily,
  isOutcomeCode,
  mapOutcomesToQuestions,
  normaliseOutcomeCode,
  normaliseQuestionOutcomeMappings,
  normaliseTaskOutcomes,
  outcomesForQuestion,
  splitOutcomeText,
  validateTaskOutcomes,
} from '../lib/task-outcomes.js';

const supportedCodes = [
  'PD4-1',
  'PDHPE12-1',
  'HM-12-06',
  'MA5.3-1',
  'EN12-1',
  'SC5-7WS',
  'HMS-12-01',
  'SC5-WS-01',
  'MAO-WM-01',
  'MST-12-S1-01',
  'PW-LSWS-01',
];

for (const code of supportedCodes) {
  assert.equal(normaliseOutcomeCode(code), code, `${code} should be supported`);
  assert.equal(isOutcomeCode(code.toLowerCase()), true, `${code} should normalise case`);
}
assert.equal(isOutcomeCode('SC5'), false);
assert.equal(isOutcomeCode('NOT-A-CODE'), false);
assert.equal(isOutcomeCode('SC5-WS-01<script>'), false);

assert.equal(inferOutcomeCourseFamily('SC5-WS-01'), 'Science');
assert.equal(inferOutcomeCourseFamily('MAO-WM-01'), 'Mathematics');
assert.equal(inferOutcomeCourseFamily('MST-12-S1-01'), 'Mathematics');
assert.equal(inferCourseFamily('HSC English Advanced'), 'English');
assert.equal(inferCourseFamily('Health and Movement Science'), 'PDHPE');

const pasted = [
  'Syllabus outcomes assessed:',
  'SC5-WS-01Selects and uses scientific processes',
  'MAO-WM-01Applies mathematical reasoning',
  'MST-12-S1-01Uses statistical analysis',
].join('');
assert.deepEqual(splitOutcomeText(pasted), [
  'SC5-WS-01Selects and uses scientific processes',
  'MAO-WM-01Applies mathematical reasoning',
  'MST-12-S1-01Uses statistical analysis',
]);
assert.equal(
  normaliseTaskOutcomes(['SC5-WS-01: DNA analysis supports the conclusion.']).outcomes[0].descriptor,
  'DNA analysis supports the conclusion.',
);

const structuredInput = [{
  id: 'nesa:sc5-ws-01',
  code: 'sc5 – ws – 01',
  descriptor: '  Selects and uses scientific processes.  ',
  syllabus: {
    id: 'science-7-10-2023',
    title: 'Science 7–10',
    version: '2023',
    year: 2023,
    stage: '5',
    course: 'Science',
    source_url: 'https://curriculum.example.edu.au/science',
  },
  source: 'catalogue',
}];
const structured = validateTaskOutcomes(structuredInput, { expectedCourse: 'Science' });
assert.equal(structured.ok, true);
assert.deepEqual(structured.outcomes, [{
  id: 'nesa:sc5-ws-01',
  code: 'SC5-WS-01',
  descriptor: 'Selects and uses scientific processes.',
  syllabus: {
    id: 'science-7-10-2023',
    title: 'Science 7–10',
    version: '2023',
    year: 2023,
    stage: '5',
    course: 'Science',
    source_url: 'https://curriculum.example.edu.au/science',
  },
  source: 'catalogue',
}]);

const tolerantBareCode = normaliseTaskOutcomes(['SC5-WS-01']);
assert.equal(tolerantBareCode.ok, true);
assert.equal(tolerantBareCode.outcomes[0].descriptor, undefined);
assert.equal(
  tolerantBareCode.issues.find(issue => issue.code === 'descriptor_required')?.severity,
  'warning',
);
const strictBareCode = validateTaskOutcomes(['SC5-WS-01']);
assert.equal(strictBareCode.ok, false);
assert.equal(
  strictBareCode.issues.find(issue => issue.code === 'descriptor_required')?.severity,
  'error',
);

const enrichedDuplicate = validateTaskOutcomes([
  'SC5-WS-01',
  {
    code: 'SC5-WS-01',
    descriptor: 'Selects and uses scientific processes.',
    syllabus: { course: 'Science' },
  },
]);
assert.equal(enrichedDuplicate.ok, true);
assert.equal(enrichedDuplicate.outcomes.length, 1);
assert.equal(enrichedDuplicate.outcomes[0].descriptor, 'Selects and uses scientific processes.');
assert.equal(enrichedDuplicate.issues.some(issue => issue.code === 'duplicate_outcome'), true);
assert.equal(enrichedDuplicate.issues.some(issue => issue.code === 'descriptor_required'), false);

const capped = normaliseTaskOutcomes(
  Array.from({ length: 13 }, (_, index) => ({
    code: `SC5-WS-${String(index + 1).padStart(2, '0')}`,
    descriptor: `Science outcome descriptor ${index + 1}.`,
  })),
  { maxOutcomes: 4 },
);
assert.equal(capped.ok, false);
assert.equal(capped.truncated, true);
assert.equal(capped.outcomes.length, 4);
assert.equal(capped.issues.some(issue => issue.code === 'too_many_outcomes'), true);

const customOne = normaliseTaskOutcomes(['  Constructs an evidence-based explanation.  ']);
const customTwo = normaliseTaskOutcomes(['constructs   an evidence-based explanation.']);
assert.equal(customOne.outcomes[0].id, customTwo.outcomes[0].id);
assert.equal(customOne.outcomes[0].descriptor, 'Constructs an evidence-based explanation.');
assert.equal(customOne.outcomes[0].code, undefined);

const catalogue = validateTaskOutcomes(
  [{ code: 'SC5-WS-01', descriptor: 'Teacher-entered wording.' }],
  {
    expectedCourse: 'Science',
    catalogueResolver: code => ({
      id: 'nesa:science:sc5-ws-01',
      code,
      descriptor: 'Validated custom catalogue descriptor.',
      syllabus: { title: 'Science 7–10', version: '2023', course: 'Science' },
      courses: ['Science'],
    }),
  },
);
assert.equal(catalogue.ok, true);
assert.equal(catalogue.outcomes[0].id, 'nesa:science:sc5-ws-01');
assert.equal(catalogue.outcomes[0].descriptor, 'Validated custom catalogue descriptor.');
assert.equal(catalogue.outcomes[0].source, 'catalogue');
assert.equal(
  catalogue.issues.some(issue => issue.code === 'catalogue_descriptor_replaced'),
  true,
);

const courseMismatch = normaliseTaskOutcomes(
  [{ code: 'SC5-WS-01', descriptor: 'Uses scientific processes.' }],
  { expectedCourse: 'Mathematics Advanced' },
);
assert.equal(courseMismatch.ok, true);
assert.equal(courseMismatch.issues.some(issue => issue.code === 'course_mismatch'), true);
const familyOnlyMismatch = normaliseTaskOutcomes(
  [{ descriptor: 'Uses evidence.', syllabus: { course: 'Science' } }],
  { expectedCourseFamily: 'Mathematics' },
);
assert.equal(familyOnlyMismatch.issues.some(issue => issue.code === 'course_mismatch'), true);
const customMismatch = normaliseTaskOutcomes(
  [{ code: 'SC5-WS-01', descriptor: 'Uses scientific processes.' }],
  {
    expectedCourse: 'Science',
    courseMatcher: () => ({ matches: false, reason: 'Custom course rule rejected this outcome.' }),
  },
);
assert.equal(
  customMismatch.issues.find(issue => issue.code === 'course_mismatch')?.message,
  'Custom course rule rejected this outcome.',
);

const promptContext = buildOutcomePromptContext([{
  id: 'nesa:science:sc5-ws-01',
  code: 'SC5-WS-01',
  descriptor: 'Selects and uses scientific processes.',
  syllabus: { title: 'Science 7–10', version: '2023', stage: '5' },
}]);
assert.deepEqual(promptContext.references, ['nesa:science:sc5-ws-01']);
assert.deepEqual(promptContext.resolvedReferences, ['nesa:science:sc5-ws-01']);
assert.deepEqual(promptContext.unresolvedReferences, []);
assert.match(promptContext.text, /nesa:science:sc5-ws-01/);
assert.match(promptContext.text, /SC5-WS-01/);
assert.match(promptContext.text, /Selects and uses scientific processes\./);
assert.match(promptContext.text, /Science 7–10 · 2023 · Stage 5/);
assert.match(
  formatOutcomesForPrompt(['SC5-WS-01']),
  /descriptor not supplied — do not infer requirements/i,
);
const unresolvedPrompt = buildOutcomePromptContext(['SC5-WS-01']);
assert.deepEqual(unresolvedPrompt.resolvedReferences, []);
assert.deepEqual(unresolvedPrompt.unresolvedReferences, ['SC5-WS-01']);

const mappedOutcomes = [
  {
    id: 'nesa:science:sc5-ws-01',
    code: 'SC5-WS-01',
    descriptor: 'Selects and uses scientific processes.',
  },
  {
    id: 'custom-analysis',
    descriptor: 'Constructs an evidence-based explanation.',
  },
];
const arrayMappings = normaliseQuestionOutcomeMappings(
  [{
    question_id: 'q1',
    outcome_ids: ['SC5-WS-01', { id: 'custom-analysis' }, 'SC5-WS-01'],
  }],
  mappedOutcomes,
  { questionIds: ['q1', 'q2'] },
);
assert.equal(arrayMappings.ok, true);
assert.deepEqual(arrayMappings.mappings, [{
  question_id: 'q1',
  outcome_ids: ['nesa:science:sc5-ws-01', 'custom-analysis'],
}]);

const recordMappings = normaliseQuestionOutcomeMappings(
  { q2: ['custom-analysis'] },
  mappedOutcomes,
  { questionIds: ['q1', 'q2'] },
);
assert.deepEqual(recordMappings.mappings, [{
  question_id: 'q2',
  outcome_ids: ['custom-analysis'],
}]);
assert.deepEqual(
  outcomesForQuestion(mappedOutcomes, recordMappings.mappings, 'q2').map(outcome => outcome.id),
  ['custom-analysis'],
);
assert.deepEqual(
  outcomesForQuestion(mappedOutcomes, recordMappings.mappings, 'q1').map(outcome => outcome.id),
  ['nesa:science:sc5-ws-01', 'custom-analysis'],
);
assert.deepEqual(
  outcomesForQuestion(
    mappedOutcomes,
    recordMappings.mappings,
    'q1',
    { fallbackToTaskOutcomes: false },
  ),
  [],
);
assert.deepEqual(
  Object.fromEntries(
    Object.entries(
      mapOutcomesToQuestions(
        mappedOutcomes,
        recordMappings.mappings,
        ['q1', 'q2'],
        { fallbackToTaskOutcomes: false },
      ),
    ).map(([questionId, outcomes]) => [questionId, outcomes.map(outcome => outcome.id)]),
  ),
  { q1: [], q2: ['custom-analysis'] },
);

const badMappings = normaliseQuestionOutcomeMappings(
  [null, { question_id: 'missing', outcome_ids: ['unknown'] }],
  mappedOutcomes,
  { questionIds: ['q1'] },
);
assert.equal(badMappings.ok, false);
assert.equal(badMappings.issues.some(issue => issue.code === 'invalid_mapping'), true);
assert.equal(badMappings.issues.some(issue => issue.code === 'unknown_question'), true);

// Browser helper parity and structured round-trip.
const browserSource = readFileSync(new URL('../public/js/task-meta.js', import.meta.url), 'utf8');
const browserWindow: Record<string, any> = {};
vm.runInNewContext(browserSource, {
  window: browserWindow,
  URL,
  Map,
  JSON,
  Math,
  Number,
  Object,
  String,
  Array,
  RegExp,
});
const browser = browserWindow.TaskOutcomes;
assert.ok(browser);
for (const code of ['SC5-WS-01', 'MAO-WM-01', 'MST-12-S1-01']) {
  assert.equal(browser.isOutcomeCode(code), true);
}

const browserRoundTrip = JSON.parse(JSON.stringify(browser.roundTrip(structuredInput)));
assert.deepEqual(browserRoundTrip, structured.outcomes);
const browserStrict = browser.validate(['SC5-WS-01']);
assert.equal(browserStrict.ok, false);
assert.equal(
  browserStrict.issues.some((issue: { code: string }) => issue.code === 'descriptor_required'),
  true,
);
const browserMismatch = browser.normalise(
  [{ code: 'SC5-WS-01', descriptor: 'Uses scientific processes.' }],
  { expectedCourse: 'Mathematics Advanced' },
);
assert.equal(
  browserMismatch.issues.some((issue: { code: string }) => issue.code === 'course_mismatch'),
  true,
);
assert.deepEqual(
  Array.from(browserWindow.normaliseOutcomesInput(
    'SC5-WS-01Uses science MAO-WM-01Uses mathematical reasoning',
  )),
  [
    'SC5-WS-01: Uses science',
    'MAO-WM-01: Uses mathematical reasoning',
  ],
);

const rendered = browser.render([{
  code: 'SC5-WS-01',
  descriptor: '<img src=x onerror=alert(1)>',
  syllabus: {
    title: 'Science <7–10>',
    source_url: 'https://curriculum.example.edu.au/science',
  },
}]);
assert.match(rendered, /SC5-WS-01/);
assert.match(rendered, /&lt;img src=x onerror=alert\(1\)&gt;/);
assert.doesNotMatch(rendered, /<img src=x/);
assert.match(rendered, /rel="noopener noreferrer"/);
assert.doesNotMatch(
  browser.render([{
    code: 'SC5-WS-01',
    descriptor: 'Uses scientific processes.',
    syllabus: { source_url: 'javascript:alert(1)' },
  }]),
  /href=/,
);
assert.match(
  browser.render(['SC5-WS-01']),
  /Descriptor required before this outcome can guide feedback\./,
);

console.log('Task outcome normalisation and browser helper tests passed.');
