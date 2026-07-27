import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import {
  RUBRIC_LIMITS,
  validateParsedRubric,
} from '../lib/parse-rubric-with-ai.js';
import {
  addStableCriterionIds,
  formatStructuredRubricForFeedback,
  stableCriterionRequirements,
} from '../lib/feedback-criteria.js';

const bandSource = [
  'Grade A (17-20 marks): Highly Developed',
  'Sustains a perceptive judgement.',
  'Integrates specific evidence.',
  'Grade B (13-16 marks): Developed',
  'Sustains a clear judgement.',
].join('\n');

const bandParse = validateParsedRubric(bandSource, {
  format: 'band',
  bands: [
    {
      range: '17–20',
      letter: 'A',
      label: 'Highly Developed',
      criteria: ['Sustains a perceptive judgement.', 'Integrates specific evidence.'],
    },
    {
      range: '13–16',
      letter: 'B',
      label: 'Developed',
      criteria: ['Sustains a clear judgement.'],
    },
  ],
});
assert.deepEqual(bandParse?.bands?.[0], {
  range: '17–20',
  letter: 'A',
  label: 'Highly Developed',
  criteria: ['Sustains a perceptive judgement.', 'Integrates specific evidence.'],
});
assert.equal(validateParsedRubric(bandSource, {
  format: 'band',
  bands: [{
    range: 'Grade A (17–20 marks)',
    criteria: ['Sustains a perceptive judgement.'],
  }],
}), null, 'band letters and labels must not be mixed into the marks range');

assert.equal(validateParsedRubric(bandSource, {
  format: 'band',
  bands: [{
    range: '17–20',
    letter: 'A',
    label: 'Excellent',
    criteria: ['Writes with sophisticated insight.'],
  }],
}), null, 'paraphrased or invented copy must be rejected');

assert.equal(validateParsedRubric('Analysis (3 marks)', {
  format: 'criterion',
  criteria: [{ id: 'C9', name: 'Analysis', range: '3', details: [] }],
}), null, 'an ID absent from the raw source must not be invented');

const criterionSource = [
  'C9. Analysis (3 marks)',
  'Explains relationships using evidence.',
].join('\n');
const criterionParse = validateParsedRubric(criterionSource, {
  format: 'criterion',
  criteria: [{
    id: 'C9',
    name: 'Analysis',
    range: '3',
    details: ['Explains relationships using evidence.'],
  }],
});
assert.equal(criterionParse?.criteria?.[0].id, 'C9');
assert.match(
  formatStructuredRubricForFeedback(criterionParse)?.text || '',
  /^C9\. Analysis/m,
);

const tooManyBands = Array.from({ length: RUBRIC_LIMITS.rows + 1 }, (_, index) => ({
  range: String(index + 1),
  criteria: ['Descriptor'],
}));
assert.equal(
  validateParsedRubric(
    `${tooManyBands.map((band) => band.range).join(' ')} Descriptor`,
    { format: 'band', bands: tooManyBands },
  ),
  null,
);

const grouped = addStableCriterionIds([
  'Analysis',
  '- Explains relationships.',
  '- Uses relevant evidence.',
  'Communication',
  '• Organises ideas clearly.',
].join('\n'), 'criterion');
assert.deepEqual(grouped?.ids, ['C1', 'C2']);
assert.equal(grouped?.text, [
  'C1. Analysis',
  '   - Explains relationships.',
  '   - Uses relevant evidence.',
  'C2. Communication',
  '   - Organises ideas clearly.',
].join('\n'));
assert.deepEqual(stableCriterionRequirements(grouped?.text), {
  C1: 'Analysis — Explains relationships. — Uses relevant evidence.',
  C2: 'Communication — Organises ideas clearly.',
});

assert.equal(
  addStableCriterionIds(
    Array.from({ length: 13 }, (_, index) => `Criterion ${index + 1}`).join('\n'),
    'criterion',
  ),
  null,
);

const rubricScript = readFileSync(
  new URL('../public/js/rubric.js', import.meta.url),
  'utf8',
);
const browser: Record<string, any> = {};
runInNewContext(rubricScript, browser);

const tableParse = browser.parseRubric([
  '| Grade | Range | Level | Descriptor |',
  '| --- | --- | --- | --- |',
  '| A | 17-20 | Highly Developed | Sustains a perceptive judgement. |',
  '| B | 13-16 | Developed | Sustains a clear judgement. |',
].join('\n'));
assert.equal(tableParse.format, 'band');
assert.deepEqual(
  JSON.parse(JSON.stringify(tableParse.bands[0])),
  {
    range: '17–20',
    criteria: ['Sustains a perceptive judgement.'],
    letter: 'A',
    label: 'Highly Developed',
  },
);

const browserCriterion = browser.parseRubric([
  'C1. Analysis (3 marks)',
  '- Explains relationships.',
  'C2. Communication (2 marks)',
  '- Organises ideas clearly.',
].join('\n'));
assert.equal(browserCriterion.format, 'criterion');
assert.equal(browserCriterion.criteria[0].id, 'C1');
assert.equal(browserCriterion.criteria[0].range, '3');

const overComplexBrowserRubric = Array.from(
  { length: 13 },
  (_, index) => `${index + 1} marks: Descriptor ${index + 1}`,
).join('\n');
assert.equal(browser.parseRubric(overComplexBrowserRubric), null);

const taskRoute = readFileSync(new URL('../api/task.ts', import.meta.url), 'utf8');
assert.match(
  taskRoute,
  /The criteria were saved as text, but ProofReady could not verify their structure\./,
  'a failed manual rubric parse must be surfaced to the author',
);
assert.match(
  taskRoute,
  /questionCriteriaWarnings\.push\(\.\.\.enriched\.warnings\)/,
  'per-question parse warnings must reach the create response',
);
assert.match(
  taskRoute,
  /authoringWarnings\.push\(\.\.\.enriched\.warnings\)/,
  'per-question parse warnings must reach the edit response',
);

console.log('rubric parser hardening checks passed');
