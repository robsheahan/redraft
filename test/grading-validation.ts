import assert from 'node:assert/strict';
import {
  validateBandMark,
  validateCriterionMarks,
  validateTotalMark,
} from '../lib/grading-validation.js';

const criterionRubric = {
  format: 'criterion',
  criteria: [
    { name: 'Knowledge', range: '4', details: ['Uses relevant knowledge.'] },
    { name: 'Analysis', range: '0–6', details: ['Develops an analysis.'] },
  ],
};

assert.deepEqual(
  validateCriterionMarks([
    { name: 'Knowledge', mark: 3 },
    { name: 'Analysis', mark: 5.5 },
  ], criterionRubric, 10),
  {
    marks: [
      { name: 'Knowledge', mark: 3, max: 4 },
      { name: 'Analysis', mark: 5.5, max: 6 },
    ],
    total: 8.5,
  },
);
assert.match(
  (validateCriterionMarks([
    { name: 'Knowledge', mark: 5 },
    { name: 'Analysis', mark: 5 },
  ], criterionRubric, 10) as { error: string }).error,
  /cannot exceed 4/i,
);
assert.match(
  (validateCriterionMarks([
    { name: 'Knowledge', mark: 3 },
    { name: 'Invented', mark: 2 },
  ], criterionRubric, 10) as { error: string }).error,
  /unknown criterion/i,
);
assert.match(
  (validateCriterionMarks([
    { name: 'Same', mark: 1 },
  ], {
    format: 'criterion',
    criteria: [
      { name: 'Same', range: '1', details: [] },
      { name: 'Same', range: '1', details: [] },
    ],
  }, 2) as { error: string }).error,
  /duplicate criterion/i,
);

const bandRubric = {
  format: 'band',
  bands: [
    { name: 'High', range: '8–10', details: ['Sustained response.'] },
    { name: 'Sound', range: '5-7', details: ['Sound response.'] },
    { name: 'Developing', range: '1 to 4', details: ['Developing response.'] },
  ],
};
assert.equal(validateBandMark({ mark: 8.5 }, 8.5, 10, bandRubric), null);
assert.match(validateBandMark({}, null, 10, bandRubric) || '', /non-negative number/i);
assert.match(validateBandMark({ mark: 11 }, 11, 10, bandRubric) || '', /cannot exceed/i);
assert.match(validateBandMark({ mark: 7.5 }, 7.5, 10, bandRubric) || '', /any band/i);
assert.match(validateBandMark({ mark: 6 }, 5, 10, bandRubric) || '', /must match/i);

assert.equal(validateTotalMark(null, 10), null);
assert.match(validateTotalMark(Number.NaN, 10) || '', /non-negative/i);
assert.match(validateTotalMark(10.5, 10) || '', /cannot exceed/i);

console.log('Grading validation checks passed.');
