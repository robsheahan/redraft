import assert from 'node:assert/strict';
import {
  buildTaskContextSnapshot,
  taskContextPublicMeta,
  taskForSubmissionContext,
} from '../lib/task-context.js';

const capturedAt = new Date('2026-07-27T01:02:03.000Z');
const authoredTask = {
  task_version: 4,
  title: '  Source analysis  ',
  instructions: 'Use the supplied source.',
  question: 'Evaluate the source.',
  questions: null,
  parts: null,
  course: 'Modern History',
  task_type: 'Source analysis',
  task_mode: 'feedback_task',
  subject_type: 'written',
  completion_only: false,
  total_marks: 10,
  due_date: '2026-08-01',
  time_limit_minutes: 45,
  outcomes: [{ code: 'MH12-3', label: 'Historical evidence' }],
  criteria: [{ label: 'Analysis', max_marks: 10 }],
  criteria_text: 'Analyse the evidence.',
  criteria_structured: {
    rows: [{ id: 'analysis', levels: [{ marks: 10, description: 'Sustained analysis' }] }],
  },
  hide_criteria_from_students: true,
  marking_guideline: 'Reward supported judgements.',
  worked_solution: 'Model response',
  lesson_builder: true,
  teacher_attachments: [
    {
      name: 'source.pdf',
      content_type: 'application/pdf',
      size: 1234,
      url: 'https://storage.invalid/private-source.pdf',
    },
    {
      name: 'image.png',
      content_type: 'image/png',
      size: 5678,
      storage_path: 'private/image.png',
    },
  ],
  allow_student_attachments: true,
  feedback_guidance: {
    version: 1,
    items: [{ id: 'g1', text: 'Check source integration.', scope: 'task' }],
  },
};

const snapshot = buildTaskContextSnapshot(authoredTask, capturedAt);
assert.equal(snapshot.captured_at, capturedAt.toISOString());
assert.equal(snapshot.task_version, 4);
assert.deepEqual(snapshot.criteria, authoredTask.criteria);
assert.equal(snapshot.hide_criteria_from_students, true);
assert.equal(snapshot.lesson_builder, true);
assert.equal(snapshot.allow_student_attachments, true);
assert.equal(snapshot.teacher_attachment_count, 2);
assert.deepEqual(snapshot.teacher_attachments, [
  { name: 'source.pdf', content_type: 'application/pdf', size: 1234 },
  { name: 'image.png', content_type: 'image/png', size: 5678 },
]);
assert.equal('url' in snapshot.teacher_attachments[0], false);
assert.equal('storage_path' in snapshot.teacher_attachments[1], false);

const laterCapture = buildTaskContextSnapshot(
  {
    ...authoredTask,
    criteria_structured: {
      rows: [{
        levels: [{ description: 'Sustained analysis', marks: 10 }],
        id: 'analysis',
      }],
    },
  },
  new Date('2026-07-28T04:05:06.000Z'),
);
assert.equal(
  laterCapture.context_hash,
  snapshot.context_hash,
  'capture time and object key order must not change the authored-context hash',
);

for (const changedTask of [
  { ...authoredTask, criteria: [{ label: 'Evidence', max_marks: 10 }] },
  { ...authoredTask, hide_criteria_from_students: false },
  { ...authoredTask, teacher_attachments: [] },
  { ...authoredTask, allow_student_attachments: false },
]) {
  assert.notEqual(
    buildTaskContextSnapshot(changedTask, capturedAt).context_hash,
    snapshot.context_hash,
  );
}

assert.deepEqual(taskContextPublicMeta(snapshot), { taskVersion: 4 });
assert.equal(taskContextPublicMeta(null), null);
assert.equal(taskContextPublicMeta([]), null);
assert.equal(taskContextPublicMeta({ task_version: 0 }), null);
assert.equal(taskContextPublicMeta({ task_version: 1.5 }), null);

const markingTask = taskForSubmissionContext(
  {
    id: 'task-1',
    class_id: 'class-1',
    task_version: 6,
    title: 'Live edited title',
    instructions: 'Live edited instructions',
    criteria: [{ label: 'Live criterion' }],
    hide_criteria_from_students: false,
    lesson_builder: false,
    teacher_attachments: [],
    allow_student_attachments: false,
  },
  snapshot,
);
assert.equal(markingTask.id, 'task-1');
assert.equal(markingTask.class_id, 'class-1');
assert.equal(markingTask.title, 'Source analysis');
assert.deepEqual(markingTask.criteria, authoredTask.criteria);
assert.equal(markingTask.hide_criteria_from_students, true);
assert.equal(markingTask.lesson_builder, true);
assert.deepEqual(markingTask.teacher_attachments, snapshot.teacher_attachments);
assert.equal(markingTask.allow_student_attachments, true);
assert.equal(markingTask.task_version, 4);
assert.equal(markingTask.live_task_version, 6);
assert.equal(markingTask.context_is_historical, true);

const noSnapshot = taskForSubmissionContext({ task_version: 3, title: 'Live' }, null);
assert.equal(noSnapshot.title, 'Live');
assert.equal(noSnapshot.task_version, 3);
assert.equal(noSnapshot.live_task_version, 3);
assert.equal(noSnapshot.context_is_historical, false);

console.log('Task context snapshot checks passed.');
