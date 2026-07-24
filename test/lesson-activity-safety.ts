import assert from 'node:assert/strict';
import {
  safeExtension,
  safeMathsReskin,
  safeScaffolding,
  safeStudentFocus,
} from '../lib/lesson-activity-safety.js';

assert.equal(
  safeStudentFocus('This time, justify each algebraic move.'),
  'This time, justify each algebraic move.',
);
assert.equal(safeStudentFocus('Do this because you struggle with algebra.'), '');
assert.equal(safeStudentFocus('You are at a developing level.'), '');
assert.equal(safeStudentFocus('x'.repeat(241)), '');

assert.deepEqual(
  safeScaffolding([' First step ', '', 'Second step', 42, 'Third step'], 2),
  ['First step', 'Second step'],
);
assert.deepEqual(safeScaffolding(['x'.repeat(321)], 3), []);
assert.equal(safeExtension(' Try a generalisation. '), 'Try a generalisation.');
assert.equal(safeExtension('x'.repeat(601)), '');

const original = 'Solve x^2 - 5x + 6 = 0 by factorising.';
assert.equal(safeMathsReskin(original, original), '');
assert.equal(safeMathsReskin(original, `  ${original.toUpperCase()}  `), '');
assert.equal(
  safeMathsReskin(original, 'Solve x^2 - 7x + 12 = 0 by factorising.'),
  'Solve x^2 - 7x + 12 = 0 by factorising.',
);
assert.equal(safeMathsReskin(original, 'x'.repeat(5_001)), '');
assert.equal(safeMathsReskin(original, 'x'.repeat(1_200)), '');

console.log('Lesson activity safety checks passed.');
