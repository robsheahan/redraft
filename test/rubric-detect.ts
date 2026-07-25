import assert from 'node:assert/strict';
import { looksLikeBandRubric, stripBandLabels } from '../lib/rubric-detect.js';

const bareRangeRubric = [
  '17–20 marks: Analyses ideas perceptively; integrates evidence.',
  '13–16 marks: Explains ideas clearly; uses evidence.',
  '9–12 marks: Describes ideas; includes some evidence.',
].join('\n');

assert.equal(looksLikeBandRubric(bareRangeRubric), true);
assert.equal(stripBandLabels(bareRangeRubric), [
  '- Analyses ideas perceptively; integrates evidence.',
  '- Explains ideas clearly; uses evidence.',
  '- Describes ideas; includes some evidence.',
].join('\n'));

const asciiBareRangeRubric = [
  '17-20: Sustained analysis',
  '13-16 marks - Clear explanation',
  '9-12 marks: Relevant description',
].join('\n');
assert.equal(looksLikeBandRubric(asciiBareRangeRubric), true);
assert.doesNotMatch(stripBandLabels(asciiBareRangeRubric), /\b\d+\s*[–—-]\s*\d+\b/);

const labelledRubric = [
  'A (17–20 marks): Outstanding',
  'B (13–16 marks): High',
  'C (9–12 marks): Sound',
].join('\n');
assert.equal(looksLikeBandRubric(labelledRubric), true);
assert.doesNotMatch(stripBandLabels(labelledRubric), /\b(?:Grade|Band|marks?)\b/i);

const ordinaryAllocations = [
  'Knowledge and understanding: 8 marks',
  'Analysis and evaluation: 6 marks',
  'Use of evidence: 4 marks',
].join('\n');
assert.equal(looksLikeBandRubric(ordinaryAllocations), false);

const criterionRanges = [
  'Criterion 1: Analysis and evaluation (3–5 marks)',
  'Criterion 2: Selection of evidence (2–4 marks)',
  'Criterion 3: Organisation (1–3 marks)',
].join('\n');
assert.equal(looksLikeBandRubric(criterionRanges), false);

console.log('Rubric detection tests passed.');
