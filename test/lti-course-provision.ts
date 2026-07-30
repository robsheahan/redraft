import assert from 'node:assert/strict';
import { enrolStudent, StudentEnrolmentError } from '../lib/lti/course-provision.js';

{
  const calls: unknown[] = [];
  const getClient = () => ({
    from(table: string) {
      calls.push(['from', table]);
      return {
        async upsert(row: unknown, options: unknown) {
          calls.push(['upsert', row, options]);
          return { error: null };
        },
      };
    },
  });

  await enrolStudent('class-1', 'student-1', getClient as any);
  assert.deepEqual(calls, [
    ['from', 'class_members'],
    [
      'upsert',
      { class_id: 'class-1', student_id: 'student-1' },
      { onConflict: 'class_id,student_id' },
    ],
  ]);
}

{
  const databaseError = {
    code: 'XX000',
    message: 'synthetic write failure',
    details: 'test details',
    hint: 'test hint',
  };
  const getClient = () => ({
    from() {
      return {
        async upsert() {
          return { error: databaseError };
        },
      };
    },
  });

  await assert.rejects(
    enrolStudent('class-1', 'student-1', getClient as any),
    (error: unknown) => {
      assert.ok(error instanceof StudentEnrolmentError);
      assert.equal(error.code, 'XX000');
      assert.equal(error.details, 'test details');
      assert.equal(error.hint, 'test hint');
      assert.match(error.message, /class membership upsert failed.*synthetic write failure/);
      assert.equal(error.cause, databaseError);
      return true;
    },
  );
}

console.log('LTI course-provision checks passed.');
