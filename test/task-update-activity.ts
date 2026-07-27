import assert from 'node:assert/strict';
import {
  isTaskEditRequest,
  normaliseExpectedTaskVersion,
  taskEditHasVersionConflict,
  taskUpdateNeedsStudentActivityConfirmation,
} from '../api/task.js';

assert.equal(isTaskEditRequest(null), false);
assert.equal(isTaskEditRequest({}), false);
assert.equal(isTaskEditRequest({ id: 'task-1' }), false);
assert.equal(isTaskEditRequest({ id: 'task-1', publish: true }), false);
assert.equal(
  isTaskEditRequest({ id: 'task-1', publish: false, confirm_student_activity: true }),
  false,
);

assert.equal(isTaskEditRequest({ id: 'task-1', title: 'Revised title' }), true);
assert.equal(isTaskEditRequest({ id: 'task-1', due_date: null }), true);
assert.equal(isTaskEditRequest({ id: 'task-1', questions: [] }), true);
assert.equal(isTaskEditRequest({ id: 'task-1', attachments: [] }), true);
assert.equal(isTaskEditRequest({ id: 'task-1', typed_response_only: false }), true);

assert.equal(
  taskUpdateNeedsStudentActivityConfirmation(false, { id: 'task-1', title: 'Changed' }),
  false,
);
assert.equal(
  taskUpdateNeedsStudentActivityConfirmation(true, { id: 'task-1', publish: false }),
  false,
);
assert.equal(
  taskUpdateNeedsStudentActivityConfirmation(true, { id: 'task-1', title: 'Changed' }),
  true,
);
assert.equal(
  taskUpdateNeedsStudentActivityConfirmation(
    true,
    { id: 'task-1', title: 'Changed', confirm_student_activity: true },
  ),
  false,
);

assert.equal(normaliseExpectedTaskVersion(undefined), null);
assert.equal(normaliseExpectedTaskVersion(''), null);
assert.equal(normaliseExpectedTaskVersion(0), null);
assert.equal(normaliseExpectedTaskVersion(1.5), null);
assert.equal(normaliseExpectedTaskVersion('2'), 2);
assert.equal(normaliseExpectedTaskVersion(7), 7);

assert.equal(taskEditHasVersionConflict(false, 2, 3), false);
assert.equal(taskEditHasVersionConflict(true, undefined, 3), false);
assert.equal(taskEditHasVersionConflict(true, 3, 3), false);
assert.equal(taskEditHasVersionConflict(true, '3', 3), false);
assert.equal(taskEditHasVersionConflict(true, 2, 3), true);

console.log('Task update activity checks passed.');
