import assert from 'node:assert/strict';
import { writtenFeedbackTaskRouteError } from '../api/generate-feedback.js';
import { mathsFeedbackTaskRouteError } from '../api/generate-maths-feedback.js';
import { canManageClasses, studentClassTaskView } from '../api/class.js';
import { canManageTasks } from '../api/task.js';
import { studentProfileCallerAllowed } from '../api/student-profile.js';
import { getExactNesaCourse } from '../data/nesa-courses.js';
import { canUseTeacherInsightsFallback } from '../lib/schools.js';

assert.equal(getExactNesaCourse('Biology')?.discipline, 'Science');
assert.equal(getExactNesaCourse('  biology  ')?.name, 'Biology');
assert.equal(getExactNesaCourse('Year   9   English')?.name, 'Year 9 English');
assert.equal(getExactNesaCourse('a'), null);
assert.equal(getExactNesaCourse('Totally Unknown Biology Foo'), null);
assert.equal(getExactNesaCourse('Biology Extension Made Up'), null);
assert.equal(getExactNesaCourse('HSC Biology'), null);

const authoritativeStudent = {
  app_metadata: { role: 'student' },
  user_metadata: { role: 'teacher' },
} as any;
const authoritativeTeacher = {
  app_metadata: { role: 'teacher' },
  user_metadata: { role: 'student' },
} as any;
assert.equal(canManageClasses(authoritativeStudent), false);
assert.equal(canManageTasks(authoritativeStudent), false);
assert.equal(canUseTeacherInsightsFallback(authoritativeStudent), false);
assert.equal(canManageClasses(authoritativeTeacher), true);
assert.equal(canManageTasks(authoritativeTeacher), true);
assert.equal(canUseTeacherInsightsFallback(authoritativeTeacher), true);

const hiddenClassTask = {
  id: 'hidden-task',
  criteria: [{ criterion: 'PRIVATE_CRITERION' }],
  criteria_text: 'PRIVATE_RUBRIC_TEXT',
  hide_criteria_from_students: true,
  notes: 'PRIVATE_TEACHER_NOTE',
  lti_line_item_url: 'PRIVATE_LTI_URL',
};
const ungradedClassTaskView = studentClassTaskView(hiddenClassTask, {
  graded_at: null,
  total_mark: null,
  submitted_for_marking: true,
});
assert.equal(ungradedClassTaskView.criteria, null);
assert.equal(ungradedClassTaskView.criteria_text, null);
assert.equal('notes' in ungradedClassTaskView, false);
assert.equal('lti_line_item_url' in ungradedClassTaskView, false);

const gradedClassTaskView = studentClassTaskView(hiddenClassTask, {
  graded_at: '2026-07-25T00:00:00.000Z',
  total_mark: 8,
  submitted_for_marking: true,
});
assert.deepEqual(gradedClassTaskView.criteria, hiddenClassTask.criteria);
assert.equal(gradedClassTaskView.criteria_text, hiddenClassTask.criteria_text);

assert.equal(
  writtenFeedbackTaskRouteError({
    task_mode: 'feedback_task',
    subject_type: 'essay',
    questions: null,
  }),
  null,
);
assert.match(
  writtenFeedbackTaskRouteError({
    task_mode: 'quick_task',
    subject_type: 'essay',
    questions: null,
  }) || '',
  /only available for take-home feedback tasks/i,
);
assert.match(
  writtenFeedbackTaskRouteError({
    task_mode: 'feedback_task',
    subject_type: 'maths',
    questions: null,
  }) || '',
  /not a single written-response task/i,
);
assert.match(
  writtenFeedbackTaskRouteError({
    task_mode: 'feedback_task',
    subject_type: 'essay',
    questions: [{ id: 'q1' }],
  }) || '',
  /multiple questions/i,
);
// An empty legacy JSON array is still the scalar-question route.
assert.equal(
  writtenFeedbackTaskRouteError({
    task_mode: 'feedback_task',
    subject_type: 'essay',
    questions: [],
  }),
  null,
);

assert.equal(
  mathsFeedbackTaskRouteError({
    task_mode: 'feedback_task',
    subject_type: 'maths',
    questions: null,
  }),
  null,
);
assert.match(
  mathsFeedbackTaskRouteError({
    task_mode: 'marked_task',
    subject_type: 'maths',
    questions: null,
  }) || '',
  /only available for take-home feedback tasks/i,
);
assert.match(
  mathsFeedbackTaskRouteError({
    task_mode: 'feedback_task',
    subject_type: 'essay',
    questions: null,
  }) || '',
  /not a maths task/i,
);
assert.match(
  mathsFeedbackTaskRouteError({
    task_mode: 'feedback_task',
    subject_type: 'maths',
    questions: [{ id: 'forged-written-question' }],
  }) || '',
  /multi-question format/i,
);

assert.equal(
  studentProfileCallerAllowed({ app_metadata: { role: 'student' } }, false),
  false,
  'students must not receive profiles derived from silent marked/quick-task signals',
);
assert.equal(
  studentProfileCallerAllowed({ app_metadata: { role: 'teacher' } }, false),
  true,
  'teachers may request profiles subject to the endpoint scope check',
);
assert.equal(
  studentProfileCallerAllowed({ app_metadata: { role: 'student' } }, true),
  true,
  'global administrators retain the explicit override path',
);

console.log('Feedback route-guard checks passed.');
