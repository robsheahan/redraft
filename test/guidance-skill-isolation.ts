import assert from 'node:assert/strict';
import {
  guidanceNeedsIndependentSkillPass,
  resolveGuidanceIndependentSkillAssessment,
} from '../lib/guidance-independent-skills.js';

const coupled = [{ dimension: 'W3', level: 'developing' }];
const independent = [{ dimension: 'W3', level: 'secure' }];

assert.equal(guidanceNeedsIndependentSkillPass(null), false);
assert.equal(
  guidanceNeedsIndependentSkillPass({
    version: 1,
    items: [{
      id: 'g1',
      kind: 'prioritise',
      text: 'Prioritise evidence integration.',
      scope: { kind: 'task' },
    }],
  }),
  true,
);
assert.equal(
  guidanceNeedsIndependentSkillPass('Legacy private teacher checking note.'),
  true,
);

let generated = 0;
assert.deepEqual(
  await resolveGuidanceIndependentSkillAssessment({
    guidance: null,
    coupledAssessment: coupled,
    generateIndependent: async () => {
      generated += 1;
      return independent;
    },
  }),
  coupled,
);
assert.equal(generated, 0, 'an empty-guidance task should reuse the existing read');

assert.deepEqual(
  await resolveGuidanceIndependentSkillAssessment({
    guidance: {
      version: 1,
      items: [{
        id: 'g2',
        kind: 'watch_for',
        text: 'Watch for unsupported claims.',
        scope: { kind: 'task' },
      }],
    },
    coupledAssessment: coupled,
    generateIndependent: async () => {
      generated += 1;
      return independent;
    },
  }),
  independent,
);
assert.equal(generated, 1);

let capturedError: unknown = null;
assert.equal(
  await resolveGuidanceIndependentSkillAssessment({
    guidance: 'Private answer anchor.',
    coupledAssessment: coupled,
    generateIndependent: async () => {
      throw new Error('provider unavailable');
    },
    onIndependentError: (error) => {
      capturedError = error;
    },
  }),
  null,
  'a failed clean pass must not fall back to the guidance-exposed rating',
);
assert.match(String(capturedError), /provider unavailable/);

console.log('Guidance-independent skill assessment checks passed.');
