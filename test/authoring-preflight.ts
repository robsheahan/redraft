import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(
  new URL('../public/js/authoring-preflight.js', import.meta.url),
  'utf8',
);
const browserWindow: Record<string, any> = {};
vm.runInNewContext(source, {
  window: browserWindow,
  Map,
  Set,
  Array,
  Object,
  String,
});
const preflight = browserWindow.AuthoringPreflight;
assert.ok(preflight);

const outcomes = [
  { id: 'o1', code: 'SC5-WS-01', descriptor: 'Uses scientific processes.' },
  { id: 'o2', descriptor: 'Constructs an evidence-based explanation.' },
];
const aligned = preflight.evaluate({
  outcomes,
  questions: [{
    id: 'q1',
    outcome_ids: ['o1'],
    criteria_structured: {
      format: 'criterion',
      criteria: [{
        id: 'C1',
        name: 'Scientific reasoning',
        outcome_references: ['o1'],
      }],
      generation: {
        outcome_coverage: [{
          outcome_id: 'o1',
          status: 'aligned',
          criterion_ids: ['C1'],
        }],
      },
    },
  }, {
    id: 'q2',
    outcome_ids: ['o2'],
  }],
});
assert.equal(aligned.ok, true);
assert.equal(
  aligned.issues.some((item: any) => item.code === 'outcome_not_mapped'),
  false,
);

const gaps = preflight.evaluate({
  outcomes: [
    ...outcomes,
    { id: 'o3', code: 'SC5-WS-02' },
  ],
  questions: [{
    id: 'q1',
    outcome_ids: ['o1'],
    criteria_text: 'Scientific reasoning (3 marks)',
  }],
});
assert.equal(gaps.ok, false);
assert.equal(
  gaps.issues.some((item: any) => item.code === 'outcome_missing_descriptor'),
  true,
);
assert.equal(
  gaps.issues.some((item: any) => item.code === 'outcome_not_mapped'),
  true,
);
assert.equal(
  gaps.issues.some((item: any) => item.code === 'manual_criteria_alignment_unverified'),
  true,
);

const notAligned = preflight.evaluate({
  outcomes: [outcomes[0]],
  criteria_text: 'Analysis (5 marks)',
  criteria_structured: {
    format: 'criterion',
    criteria: [{
      id: 'C1',
      name: 'Analysis',
      outcome_references: [],
    }],
    generation: {
      outcome_coverage: [{
        outcome_id: 'o1',
        status: 'not_aligned',
        criterion_ids: [],
      }],
    },
  },
});
assert.equal(notAligned.ok, true);
assert.equal(
  notAligned.issues.some((item: any) => item.code === 'outcome_not_activated'),
  true,
);
assert.equal(
  notAligned.issues.some((item: any) => item.code === 'criterion_without_outcome'),
  true,
);

const unknownMapping = preflight.evaluate({
  outcomes,
  parts: [{ id: 'p1', label: '(a)', outcome_ids: ['missing'] }],
});
assert.equal(unknownMapping.ok, false);
assert.equal(
  unknownMapping.issues.some((item: any) => item.code === 'unknown_outcome_mapping'),
  true,
);

const warningCopy = preflight.messageFor(notAligned, 'Publish this task');
assert.match(warningCopy, /Publish this task with these alignment warnings\?/);
assert.match(warningCopy, /Choose OK to continue, or Cancel/);
assert.equal(preflight.presentation(gaps).tone, 'error');
assert.equal(preflight.presentation(aligned).status, 'Ready to publish');

const newTaskPage = readFileSync(
  new URL('../public/new-task.html', import.meta.url),
  'utf8',
);
const taskDetailPage = readFileSync(
  new URL('../public/task-detail.html', import.meta.url),
  'utf8',
);
for (const [path, page] of [
  ['new-task.html', newTaskPage],
  ['task-detail.html', taskDetailPage],
] as const) {
  assert.match(
    page,
    /<script src="\/js\/authoring-preflight\.js"><\/script>/,
    `${path} must load the shared alignment preflight`,
  );
  assert.match(
    page,
    /authoring-alignment-summary/,
    `${path} must render a compact alignment summary`,
  );
}
assert.match(
  newTaskPage,
  /const taskPayload = \{[\s\S]+if \(publish && !runNewTaskPublicationPreflight\(taskPayload\)\)[\s\S]+JSON\.stringify\(taskPayload\)/,
  'new-task publish must preflight the exact payload sent to the API',
);
assert.match(
  taskDetailPage,
  /if \(publish && !runTaskPublicationPreflight\([\s\S]{0,240}currentTask[\s\S]{0,240}'Publish this task'/,
  'publishing a stored draft must run the alignment preflight',
);
assert.match(
  taskDetailPage,
  /currentTask\.published_at[\s\S]{0,320}runTaskPublicationPreflight\([\s\S]{0,320}\{ \.\.\.currentTask, \.\.\.updated \}/,
  'edits to a published task must preflight the proposed stored payload',
);
assert.doesNotMatch(
  newTaskPage,
  /Replace (?:this question’s existing criteria|it with a generated one)\?/,
  'new-task generation must stage a review candidate instead of confirm-and-replace',
);
assert.match(
  newTaskPage,
  /function showGeneratedCriteriaCandidate\([\s\S]{0,2200}criteria-diff-keep[\s\S]+showGeneratedCriteriaCandidate\(\{/,
  'task-level generation must render a before/after candidate with an explicit apply action',
);
assert.match(
  newTaskPage,
  /exam-written-criteria[\s\S]+criteria === row\._generatedCriteriaText[\s\S]+q\.criteria_structured = row\._criteriaStructured/,
  'written exam criteria and unchanged generation metadata must survive into questions[]',
);
assert.match(
  newTaskPage,
  /Generate guideline for this part[\s\S]+maths-part-guideline-diff[\s\S]+\/api\/generate-marking-guideline[\s\S]+Review generated marking guideline/,
  'multi-part maths authoring must generate a reviewable per-part guideline candidate',
);
assert.match(
  newTaskPage,
  /Apply this mapping to all/,
  'new-task row mappings must expose an explicit apply-to-all action',
);
assert.match(
  taskDetailPage,
  /currentTask\.task_mode === 'feedback_task' \|\| currentTask\.task_mode === 'marked_task'/,
  'written question criteria must remain editable on both feedback and marked tasks',
);
assert.match(
  taskDetailPage,
  /Teacher-only: hidden while students work and revealed after grading\./,
  'marked-task written criteria must be labelled with their student visibility boundary',
);
assert.match(
  taskDetailPage,
  /Apply this mapping to all questions[\s\S]+Apply this mapping to all parts/,
  'task-detail editing must expose explicit bulk mapping for both question and part sets',
);

console.log('Authoring alignment preflight checks passed.');
