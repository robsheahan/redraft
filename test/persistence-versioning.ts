import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

function source(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
}

const taskRoute = source('api/task.ts');
assert.match(taskRoute, /\.eq\('task_version', guardedTaskVersion\)/);
assert.match(taskRoute, /code: 'TASK_EDIT_CONFLICT'/);
assert.match(taskRoute, /patch\.class_feedback_task_version = null/);

const taskEditor = source('public/task-detail.html');
assert.match(taskEditor, /expected_task_version:\s*Number\(currentTask\.task_version\) \|\| 1/);

const studentHistoryRoute = source('api/me.ts');
assert.match(
  studentHistoryRoute,
  /\.select\('[^']*task_context[^']*'\)/,
  'student draft history must load the captured task version',
);
assert.match(studentHistoryRoute, /taskContextPublicMeta\(draft\.task_context\)/);
assert.match(
  studentHistoryRoute,
  /draft\.task_context = context\s*\?\s*\{ task_version: context\.taskVersion \}\s*:\s*null/s,
  'the student projection must expose only version metadata, not private snapshot content',
);

for (const path of ['public/feedback.html', 'public/feedback-maths.html']) {
  const page = source(path);
  assert.match(page, /Feedback generated/);
  assert.match(page, /using task version/);
  assert.match(page, /Legacy feedback — task context was not recorded\./);
}

const markingRoute = source('api/submit-for-marking.ts');
assert.match(
  markingRoute,
  /\.select\('activity, is_differentiated, task_version'\)/,
);
assert.match(markingRoute, /const activityIsCurrent =/);
assert.match(markingRoute, /Number\(act\.task_version\).*Number\(\(task as any\)\.task_version\)/s);

for (const path of [
  'api/generate-feedback.ts',
  'api/generate-multi-feedback.ts',
  'api/generate-maths-feedback.ts',
]) {
  const route = source(path);
  const duplicateBranch = route.slice(route.indexOf("code === '23505'"));
  assert.match(
    duplicateBranch,
    /\.select\('[^']*task_context[^']*'\)/,
    `${path} must reload the winner's task_context`,
  );
  assert.match(
    duplicateBranch,
    /taskContext:\s*taskContextPublicMeta\(persistedWinner\.task_context\)/,
    `${path} must return metadata from the persisted winner`,
  );
}

const classFeedbackRoute = source('api/generate-class-feedback.ts');
assert.match(classFeedbackRoute, /class_feedback_task_version:\s*currentTaskVersion/);
assert.match(classFeedbackRoute, /\.eq\('task_version', currentTaskVersion\)/);
assert.match(classFeedbackRoute, /if \(!cachedTask\)/);
assert.match(classFeedbackRoute, /code: 'TASK_EDIT_CONFLICT'/);

const migration = source('supabase/migrations/20260727071433_feedback_authoring_context.sql');
assert.match(
  migration,
  /add column if not exists class_feedback_task_version integer/,
);
assert.match(
  migration,
  /check \(class_feedback_task_version is null or class_feedback_task_version >= 1\)/,
);

const taskContextConstraint = migration.slice(
  migration.indexOf('add constraint submissions_task_context_object_check'),
  migration.indexOf('-- feedback_trace has one of four writer-compatible shapes:'),
);
assert.match(taskContextConstraint, /task_context is null/);
assert.match(taskContextConstraint, /jsonb_typeof\(task_context -> 'schema_version'\) = 'number'/);
assert.match(taskContextConstraint, /task_context ->> 'schema_version' = '1'/);
assert.match(taskContextConstraint, /jsonb_typeof\(task_context -> 'task_version'\) = 'number'/);
assert.match(taskContextConstraint, /task_context ->> 'task_version' ~ '\^\[1-9\]\[0-9\]\*\$'/);
assert.match(taskContextConstraint, /jsonb_typeof\(task_context -> 'captured_at'\) = 'string'/);
assert.match(taskContextConstraint, /task_context ->> 'context_hash' ~ '\^\[0-9a-f\]\{64\}\$'/);
assert.match(
  taskContextConstraint,
  /\) is true/,
  'missing JSON keys must not pass a CHECK as SQL unknown',
);

const feedbackTraceConstraint = migration.slice(
  migration.indexOf('add constraint submissions_feedback_trace_object_check'),
  migration.indexOf('-- Submission context is append-once.'),
);
assert.match(feedbackTraceConstraint, /feedback_trace is null/);
assert.match(feedbackTraceConstraint, /task_context is not null/);
assert.match(feedbackTraceConstraint, /feedback_trace ->> 'schema_version' = '1'/);
assert.match(feedbackTraceConstraint, /feedback_trace ->> 'task_version' = task_context ->> 'task_version'/);
assert.match(feedbackTraceConstraint, /feedback_trace -> 'guidance_hash' = 'null'::jsonb/);
assert.match(feedbackTraceConstraint, /feedback_trace ->> 'guidance_hash' ~ '\^\[0-9a-f\]\{64\}\$'/);
assert.match(feedbackTraceConstraint, /feedback_trace -> 'guidance_references'\) = 'array'/);
assert.match(feedbackTraceConstraint, /feedback_trace -> 'outcome_references'\) = 'array'/);
assert.match(feedbackTraceConstraint, /'multi_question',\s*'maths',\s*'maths_multipart'/s);
assert.match(feedbackTraceConstraint, /feedback_trace -> 'questions'\) = 'array'/);
assert.match(feedbackTraceConstraint, /feedback_trace -> 'trace'\) = 'object'/);
assert.match(feedbackTraceConstraint, /feedback_trace -> 'parts'\) = 'array'/);
assert.match(
  feedbackTraceConstraint,
  /\) is true/,
  'malformed trace objects must not pass a CHECK as SQL unknown',
);

const immutableFunction = migration.slice(
  migration.indexOf('create or replace function public.prevent_submission_context_mutation()'),
  migration.indexOf('-- Preserve up to 2,000 characters of legacy intent'),
);
assert.match(immutableFunction, /returns trigger/);
assert.match(immutableFunction, /security invoker/);
assert.match(immutableFunction, /set search_path = ''/);
assert.doesNotMatch(immutableFunction, /security definer/);
assert.match(
  immutableFunction,
  /old\.task_context is not null\s+and new\.task_context is distinct from old\.task_context/s,
);
assert.match(
  immutableFunction,
  /old\.feedback_trace is not null\s+and new\.feedback_trace is distinct from old\.feedback_trace/s,
);
assert.match(
  immutableFunction,
  /revoke execute on function public\.prevent_submission_context_mutation\(\)\s+from public, anon, authenticated/s,
);
assert.match(
  immutableFunction,
  /before update of task_context, feedback_trace\s+on public\.submissions/s,
  'unrelated grading updates must not invoke the immutability trigger',
);

const writtenFeedbackRoute = source('api/generate-feedback.ts');
assert.match(writtenFeedbackRoute, /const feedbackTrace = buildFeedbackTraceEnvelope\(/);

const multiFeedbackRoute = source('api/generate-multi-feedback.ts');
assert.match(
  multiFeedbackRoute,
  /schema_version: 1,\s*kind: 'multi_question',\s*task_version: taskContext\.task_version,\s*questions: questionTraces/s,
);

const mathsFeedbackRoute = source('api/generate-maths-feedback.ts');
assert.match(
  mathsFeedbackRoute,
  /schema_version: 1,\s*kind: 'maths',\s*task_version: taskContext\.task_version,\s*trace: buildFeedbackTraceEnvelope/s,
);
assert.match(
  mathsFeedbackRoute,
  /schema_version: 1,\s*kind: 'maths_multipart',\s*task_version: taskContext\.task_version,\s*parts:/s,
);

const legacyCacheMigration = source(
  'supabase/migrations/20260727072402_invalidate_legacy_class_feedback_cache.sql',
);
assert.match(legacyCacheMigration, /update public\.tasks/);
assert.match(
  legacyCacheMigration,
  /where class_feedback is not null\s+and class_feedback_task_version is null/s,
);
assert.match(legacyCacheMigration, /update public\.schools/);
assert.match(legacyCacheMigration, /insights_cache = null/);
assert.doesNotMatch(
  legacyCacheMigration,
  /\bdelete\s+from\b/i,
  'cache invalidation must not delete authored tasks or student work',
);

console.log('Persistence versioning checks passed.');
