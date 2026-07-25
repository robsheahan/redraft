import assert from 'node:assert/strict';
import { extractTaskVerbs } from '../lib/task-verbs.js';

assert.deepEqual(
  extractTaskVerbs('Critically analyse the policy, then evaluate its effectiveness.'),
  ['critically analyse', 'evaluate'],
);
assert.deepEqual(
  extractTaskVerbs('Analyse the evidence and critically analyse the competing explanation.'),
  ['analyse', 'critically analyse'],
);
assert.deepEqual(
  extractTaskVerbs('Define the term, summarise the pattern and synthesise a conclusion.'),
  ['define', 'summarise', 'synthesise'],
);
assert.deepEqual(
  extractTaskVerbs('Read the assessment notification and examine the construction schedule.'),
  ['examine'],
);
assert.deepEqual(
  extractTaskVerbs('Compare and contrast the two sources.'),
  ['compare and contrast'],
);
assert.deepEqual(extractTaskVerbs('Write a response about the issue.'), []);

console.log('Task verb extraction passed.');
