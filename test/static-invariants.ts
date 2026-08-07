import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function read(path: string): string {
  return readFileSync(resolve(root, path), 'utf8');
}

function filesUnder(path: string): string[] {
  const absolute = resolve(root, path);
  return readdirSync(absolute).flatMap((name) => {
    const child = resolve(absolute, name);
    const relative = `${path}/${name}`;
    return statSync(child).isDirectory() ? filesUnder(relative) : [relative];
  });
}

// Residency copy is a compliance boundary. These were the exact false claims
// left behind when the project was confirmed to be in Supabase's Tokyo region.
// Keep the check narrow enough that honest "migration to Sydney" copy is valid.
const residencyFiles = [
  'public/compliance.html',
  'public/privacy.html',
  'public/student.html',
  'public/deck.html',
  'pitch/pitch-deck.html',
  'pitch/qa.html',
  'pitch/dany-brand-brief.md',
  'pitch/canvas-lti-handover.md',
];
const forbiddenResidencyClaims = [
  'Sydney-hosted data',
  'all stored on Australian soil',
  'Your data is hosted in Australia',
  'Supabase Sydney-region database',
  'Australian Supabase region (Sydney)',
  'Data hosted in **Australia** (Supabase Sydney region)',
  'NSW-built, Sydney-hosted',
];
for (const path of residencyFiles) {
  const source = read(path);
  for (const claim of forbiddenResidencyClaims) {
    assert.equal(
      source.includes(claim),
      false,
      `${path} reintroduced the unverified residency claim: ${claim}`,
    );
  }
}

const overview = read('PROJECT_OVERVIEW.md');
assert.match(
  overview,
  /authoritative value is `app_metadata\.role`/,
  'PROJECT_OVERVIEW must identify app_metadata.role as authoritative',
);

const taskApi = read('api/task.ts');
assert.equal(
  /marked_task is kept[\s\S]{0,160}no longer produces/i.test(taskApi),
  false,
  'api/task.ts must not describe the active in-class-exam mode as unreachable',
);

const submissionsLockdown = read(
  'supabase/migrations/20260725045058_lockdown_submissions_data_api.sql',
);
assert.match(
  submissionsLockdown,
  /revoke all privileges on table[\s\S]*public\.submissions[\s\S]*from anon, authenticated/,
  'internal feedback tables must not be directly reachable through browser Data API roles',
);
assert.match(
  submissionsLockdown,
  /grant select, insert, update, delete on table[\s\S]*public\.submissions[\s\S]*to service_role/,
  'server routes must retain explicit internal-table access',
);
for (const tableName of [
  'classes',
  'class_members',
  'tasks',
  'student_profile_synthesis',
  'student_skill_profile',
  'skill_observations',
  'draft_autosaves',
]) {
  assert.match(
    submissionsLockdown,
    new RegExp(`public\\.${tableName}`),
    `browser-role lockdown must include public.${tableName}`,
  );
}
assert.match(
  submissionsLockdown,
  /drop function if exists public\.lti_find_user_by_email\(text\)/,
  'the obsolete anonymous SECURITY DEFINER user lookup must be removed',
);
for (const policyName of [
  'students read own submissions',
  'students insert own submissions',
  'students update own submissions',
  'teachers read submissions to own tasks',
]) {
  assert.match(
    submissionsLockdown,
    new RegExp(`drop policy if exists "${policyName}" on public\\.submissions`),
    `submissions lockdown must remove legacy policy: ${policyName}`,
  );
}
for (const [tableName, policyName] of [
  ['student_profile_synthesis', 'student reads own profile'],
  ['student_skill_profile', 'student reads own skill profile'],
  ['draft_autosaves', 'students read own autosaves'],
  ['draft_autosaves', 'students insert own autosaves'],
  ['draft_autosaves', 'students update own autosaves'],
  ['draft_autosaves', 'students delete own autosaves'],
]) {
  assert.match(
    submissionsLockdown,
    new RegExp(`drop policy if exists "${policyName}" on public\\.${tableName}`),
    `browser-role lockdown must remove legacy policy: ${policyName}`,
  );
}
assert.match(
  submissionsLockdown,
  /foreach protected_table[\s\S]{0,1800}has_table_privilege\('authenticated', protected_table, 'select'\)/,
  'the migration must fail closed if any protected table remains browser-readable',
);

const protectedDataApiTables =
  /\.(?:from)\(\s*['"](?:classes|class_members|tasks|submissions|student_profile_synthesis|student_skill_profile|skill_observations|draft_autosaves)['"]/;
for (const path of filesUnder('public').filter((file) => /\.(?:html|js)$/.test(file))) {
  assert.equal(
    protectedDataApiTables.test(read(path)),
    false,
    `${path} must use an authenticated API route rather than a protected base table`,
  );
}

// Feedback and final submission share the same draft-version uniqueness key.
// A 23505 winner reload must reject a concurrently persisted final row instead
// of returning null/mismatched feedback as a successful generation.
for (const path of [
  'api/generate-feedback.ts',
  'api/generate-multi-feedback.ts',
  'api/generate-maths-feedback.ts',
]) {
  const source = read(path);
  assert.match(
    source,
    /23505[\s\S]{0,2600}submitted_for_marking[\s\S]{0,1200}SUBMISSION_STATE_CHANGED/,
    `${path} must distinguish a final-submission winner in its 23505 reload path`,
  );
}
const mathsFeedbackApi = read('api/generate-maths-feedback.ts');
const writtenFeedbackApi = read('api/generate-feedback.ts');
const multiFeedbackApi = read('api/generate-multi-feedback.ts');
const studentPage = read('public/student.html');

assert.match(
  writtenFeedbackApi,
  /const \{ data: task \}[\s\S]{0,500}writtenFeedbackTaskRouteError\(task\)[\s\S]{0,160}status\(400\)/,
  'single written feedback must enforce its route family using the stored task',
);
assert.match(
  writtenFeedbackApi,
  /writtenFeedbackTaskRouteError[\s\S]{0,1000}task_mode !== 'feedback_task'[\s\S]{0,1000}subject_type !== 'essay'[\s\S]{0,1000}Array\.isArray\(task\.questions\)/,
  'single written feedback must reject non-feedback, maths, and multi-question tasks',
);
assert.match(
  writtenFeedbackApi,
  /isOwnTaskSubmission[\s\S]{0,8000}getExactNesaCourse\(String\(resolvedCourse\)\)[\s\S]{0,300}recognised course/,
  'own-task feedback must enforce exact canonical course membership before generation',
);
assert.match(
  studentPage,
  /if \(!course\)[\s\S]{0,500}NESA_COURSES[\s\S]{0,500}Choose a course from the course list/,
  'the own-task UI must require a canonical course selection',
);
assert.equal(
  /ownResponseFormat|Expected response format/.test(studentPage),
  false,
  'the own-task UI must not require teachers or students to classify a response format',
);
assert.equal(
  /OWN_TASK_RESPONSE_FORMATS|Choose a valid response format/.test(writtenFeedbackApi),
  false,
  'own-task feedback must infer cautiously from the task instead of requiring a format dropdown',
);
assert.match(
  mathsFeedbackApi,
  /const \{ data: task \}[\s\S]{0,500}mathsFeedbackTaskRouteError\(task\)[\s\S]{0,160}status\(400\)/,
  'maths feedback must enforce its route family using the stored task',
);
assert.match(
  mathsFeedbackApi,
  /mathsFeedbackTaskRouteError[\s\S]{0,1000}task_mode !== 'feedback_task'[\s\S]{0,1000}subject_type !== 'maths'/,
  'maths feedback must reject tasks outside the take-home maths route',
);

const mathsLockStart = mathsFeedbackApi.indexOf('// Lock: graded or already-submitted-for-marking');
const mathsLockEnd = mathsFeedbackApi.indexOf('// Load task + verify membership.', mathsLockStart);
const mathsLock = mathsFeedbackApi.slice(mathsLockStart, mathsLockEnd);
assert.match(mathsLock, /\.limit\(1\)/, 'maths draft lock query must be bounded');
assert.match(
  mathsLock,
  /lockErr \|\| !Array\.isArray\(lockRows\)[\s\S]{0,500}status\(403\)/,
  'maths draft lock query errors or malformed results must fail closed',
);
assert.match(
  multiFeedbackApi,
  /invalidMcOptionQuestionIds\(questions, submitted\)[\s\S]{0,300}INVALID_OPTION_SELECTION/,
  'multi-question feedback must reject forged MC option ids',
);
assert.ok(
  multiFeedbackApi.indexOf('invalidMcOptionQuestionIds(questions, submitted)') <
    multiFeedbackApi.indexOf("endpoint: 'generate-multi-feedback'"),
  'MC option validation must happen before rate limiting or feedback generation',
);

assert.match(
  mathsFeedbackApi,
  /task_parts:\s*studentPartsView/,
  'multipart maths feedback must persist a student-safe task-parts snapshot',
);
assert.match(
  mathsFeedbackApi,
  /persistedWinner\.feedback\?\.task_parts/,
  'multipart maths duplicate reload must use the persisted task-parts snapshot',
);
const mathsDuplicateReload = mathsFeedbackApi.slice(
  mathsFeedbackApi.indexOf("if (insertErr && (insertErr as any).code === '23505')"),
);
assert.equal(
  mathsDuplicateReload.includes('studentPartsView(authoredParts'),
  false,
  'multipart maths duplicate reload must fail closed instead of mixing legacy feedback with live task text',
);
const feedbackQuestions = read('lib/feedback-questions.ts');
assert.match(
  feedbackQuestions,
  /isFeedbackQuestionsTask[\s\S]{0,600}task\?\.subject_type === 'essay'/,
  'multi-question feedback route detection must reject non-written task families',
);

const meApi = read('api/me.ts');
assert.match(
  meApi,
  /const drafts = \(data \|\| \[\]\)\.map\(studentTaskDraftView\)/,
  'task-drafts must pass every student row through the safe projection',
);
assert.match(
  meApi,
  /studentTaskDraftView[\s\S]{0,500}submitted_for_marking[\s\S]{0,120}feedback = null/,
  'submitted final rows must never expose silent analytics through task-drafts JSON',
);
assert.match(
  meApi,
  /const enriched = \(data \|\| \[\]\)\.map\(\(row: any\) => \{[\s\S]{0,300}studentTaskDraftView\(row\)/,
  'the broader submissions dashboard response must apply the same pre-grade mark/final-feedback projection',
);

const classApi = read('api/class.ts');
assert.match(
  classApi,
  /const teacherAccess = canManageClasses\(user\)[\s\S]{0,700}const isOwner = teacherAccess && cls\.teacher_id === user\.id/,
  'class owner projections must require authoritative teacher role as well as row ownership',
);
assert.match(
  classApi,
  /action === 'join'[\s\S]{0,220}action === 'leave'[\s\S]{0,220}!canManageClasses\(user\)[\s\S]{0,120}status\(403\)/,
  'join/leave must remain available while class create/archive mutations require teacher role',
);
assert.match(
  classApi,
  /\.select\('[^']*criteria_text,\s*hide_criteria_from_students,\s*notes/,
  'class detail must fetch the hidden-criteria flag before projecting tasks for students',
);
assert.match(
  classApi,
  /studentClassTaskView[\s\S]{0,500}const hideCriteria = !!task\.hide_criteria_from_students && !state\?\.graded_at[\s\S]{0,220}criteria: hideCriteria \? null[\s\S]{0,120}criteria_text: hideCriteria \? null/,
  'class detail must hide rubric fields from student members until their own submission is graded',
);

const studentProfileApi = read('api/student-profile.ts');
assert.match(
  studentProfileApi,
  /studentProfileCallerAllowed\(user, globalAdmin\)[\s\S]{0,120}status\(403\)/,
  'student-profile must enforce the authoritative staff/global-admin gate',
);
assert.equal(
  studentProfileApi.includes('user.id === studentId'),
  false,
  'student-profile must not retain the old student-self bypass',
);

const taskApiAuth = read('api/task.ts');
assert.match(
  taskApiAuth,
  /const isOwner = canManageTasks\(user\) && cls\.teacher_id === user\.id/,
  'task owner projections must require authoritative teacher role as well as row ownership',
);
assert.ok(
  (taskApiAuth.match(/if \(!canManageTasks\(user\)\)/g) || []).length >= 3,
  'task create, update and delete must each require authoritative teacher role',
);

for (const path of [
  'api/generate-class-feedback.ts',
  'api/submission-grade.ts',
  'api/task-csv.ts',
  'api/task-submissions.ts',
  'api/lti/sync-task.ts',
]) {
  assert.match(
    read(path),
    /authoritativeRole\(user\) !== 'teacher'[\s\S]{0,120}status\(403\)/,
    `${path} must reject ownership-only teacher access`,
  );
}

assert.match(
  meApi,
  /case 'teacher-markbook'[\s\S]{0,180}authoritativeRole\(user\) !== 'teacher'[\s\S]{0,120}status\(403\)/,
  'teacher markbook must require authoritative teacher role before owner-scoped reads',
);

const schoolsLib = read('lib/schools.ts');
assert.match(
  schoolsLib,
  /canUseTeacherInsightsFallback[\s\S]{0,240}authoritativeRole\(user\) === 'teacher'/,
  'the own-class insights tier must derive from the authoritative teacher role',
);
assert.ok(
  (schoolsLib.match(/!canUseTeacherInsightsFallback\(user\)/g) || []).length >= 2,
  'students without explicit staff grants must be rejected with or without inferred school context',
);

const attachmentApi = read('api/attachment.ts');
assert.match(
  attachmentApi,
  /const isTeacherOwner = authoritativeRole\(user\) === 'teacher' && task\.teacher_id === user\.id/,
  'task attachment owner downloads must require authoritative teacher role',
);
assert.match(
  attachmentApi,
  /allowed = !!m && !!task\.published_at/,
  'student members must not download materials from an unpublished task',
);
assert.match(
  attachmentApi,
  /allowed = authoritativeRole\(user\) === 'teacher' && !!task && task\.teacher_id === user\.id/,
  'submission attachment teacher downloads must require authoritative teacher role',
);

const studentSearch = read('api/insights-students-search.ts');
assert.match(
  studentSearch,
  /\.in\('student_id', ids\)[\s\S]{0,320}\.in\('class_id', inScopeClassIds\)/,
  'student-search class-name enrichment must remain clamped to authorized class IDs',
);

for (const path of [
  'lib/schools.ts',
  'lib/user-names.ts',
  'api/school-members.ts',
  'api/admin-stats.ts',
  'scripts/user-info-rpc-migration.sql',
  'scripts/insights-teacher-smoke-test.ts',
  'scripts/diagnose-pcs-search.ts',
  'supabase/migrations/20260724000000_authoritative_role_rpcs.sql',
]) {
  const source = read(path);
  assert.equal(
    /user_metadata\??\.role|raw_user_meta_data->>'role'/i.test(source),
    false,
    `${path} must not read a role from user-controlled user_metadata`,
  );
}

// A submission's captured subject is an immutable routing boundary. Looking at
// the live task first can send historical maths work to the essay marker (or
// vice versa) after a teacher edits the task.
const essayMarkingPage = read('public/mark-submission.html');
const mathsMarkingPage = read('public/mark-submission-maths.html');
for (const [path, source] of [
  ['public/mark-submission.html', essayMarkingPage],
  ['public/mark-submission-maths.html', mathsMarkingPage],
] as const) {
  const submissionLookup = source.indexOf('const row = (tsData.submissions || []).find');
  const subjectResolution = source.indexOf('const submissionSubjectType = captured');
  assert.ok(
    submissionLookup >= 0 && subjectResolution > submissionLookup,
    `${path} must load the submission before choosing a marking surface`,
  );
  assert.match(
    source,
    /const submissionSubjectType = captured\s*\?\s*captured\.subject_type\s*:\s*\(task\.subject_type === 'maths' \? 'maths' : 'essay'\)/,
    `${path} must prefer task_context.subject_type and use the live task only for legacy rows`,
  );
  assert.match(
    source,
    /task\.context_is_legacy = !hasRecordedContext/,
    `${path} must explicitly distinguish context-less legacy submissions`,
  );
  assert.match(
    source,
    /Legacy — context not recorded\./,
    `${path} must label legacy marking context instead of presenting task version 1`,
  );
  assert.equal(
    /Number\(captured\.task_version\) \|\| 1/.test(source),
    false,
    `${path} must not invent captured task version 1 when the version is absent`,
  );
}
assert.match(
  essayMarkingPage,
  /window\.location\.replace\('mark-submission-maths\.html' \+ window\.location\.search \+ window\.location\.hash\)/,
  'essay marking must redirect captured maths submissions without discarding URL state',
);
assert.match(
  mathsMarkingPage,
  /window\.location\.replace\('mark-submission\.html' \+ window\.location\.search \+ window\.location\.hash\)/,
  'maths marking must redirect captured essay submissions without discarding URL state',
);

const teacherFeedbackPage = read('public/teacher-feedback.html');
assert.match(
  teacherFeedbackPage,
  /if\(d\.task_context==null\)return'Legacy — context not recorded'/,
  'teacher history must identify submissions that predate task-context capture',
);
assert.equal(
  /Number\(d\.task_context\?\.task_version\)\|\|1/.test(teacherFeedbackPage),
  false,
  'teacher history must not present a missing task context as version 1',
);
assert.match(
  teacherFeedbackPage,
  /Student evidence:[\s\S]{0,120}hit\.evidence_quote/,
  'the teacher-only outcome map must show the exact student evidence captured in the validated trace',
);

const feedbackGuidanceBrowser = read('public/js/feedback-guidance.js');
assert.match(
  feedbackGuidanceBrowser,
  /detectHiddenRequirement[\s\S]{0,1800}countConstraints[\s\S]{0,1800}evidence[\s\S]{0,1800}method_or_format/,
  'feedback guidance must detect likely hidden counts, evidence obligations, and prescribed methods or formats',
);
assert.match(
  feedbackGuidanceBrowser,
  /onPromoteRequirement[\s\S]{0,1800}promoteRequirement[\s\S]{0,1800}'instructions'[\s\S]{0,1000}'criteria'/,
  'each semantic warning must offer only the promotion targets exposed by its authoring context',
);
for (const [path, contextHook, promotionHook] of [
  ['public/new-task.html', 'newTaskGuidanceVisibleContext', 'promoteNewTaskGuidanceRequirement'],
  ['public/task-detail.html', 'editGuidanceVisibleContext', 'promoteEditGuidanceRequirement'],
] as const) {
  const source = read(path);
  assert.match(
    source,
    new RegExp(`getVisibleContext:\\s*${contextHook}`),
    `${path} must provide scope-aware visible guidance context`,
  );
  assert.match(
    source,
    new RegExp(`onPromoteRequirement:\\s*${promotionHook}`),
    `${path} must wire actionable hidden-requirement promotion`,
  );
  assert.match(
    source,
    /field\.value = existing \+ separator \+ requirement/,
    `${path} must append promoted requirements without overwriting existing text`,
  );
}

const authoringPreflightBrowser = read('public/js/authoring-preflight.js');
const newTaskAuthoringPage = read('public/new-task.html');
const taskDetailAuthoringPage = read('public/task-detail.html');
assert.match(
  newTaskAuthoringPage,
  /data-kind="take_home">Formative Task<\/button>/,
  'the feedback assessment option must use the Formative Task label',
);
assert.match(
  newTaskAuthoringPage,
  /data-kind="in_class_exam">Summative Task<\/button>/,
  'the marked assessment option must use the Summative Task label',
);
assert.doesNotMatch(
  newTaskAuthoringPage,
  />Take-home assessment<|>In-class exam</,
  'the old assessment subtype labels must not be shown on the new-task page',
);
assert.match(
  authoringPreflightBrowser,
  /function evaluate\(options\)[\s\S]+function messageFor\(result, actionLabel\)[\s\S]+function renderSummary\(mount, result\)/,
  'the shared publication preflight must expose deterministic evaluation, confirmation copy, and a compact summary renderer',
);
assert.match(
  newTaskAuthoringPage,
  /if \(publish && !runNewTaskPublicationPreflight\(taskPayload\)\)[\s\S]{0,500}JSON\.stringify\(taskPayload\)/,
  'new-task publishing must preflight the exact payload before sending it',
);
assert.match(
  taskDetailAuthoringPage,
  /currentTask\.published_at[\s\S]{0,500}runTaskPublicationPreflight\([\s\S]{0,500}\{ \.\.\.currentTask, \.\.\.updated \}/,
  'saving edits to a published task must preflight the proposed task',
);
assert.match(
  taskDetailAuthoringPage,
  /renderSamplePreviewPanel\(task\)[\s\S]+authFetch\('\/api\/preview-feedback'/,
  'written feedback task detail must expose the teacher sample-preview flow',
);
assert.match(
  taskDetailAuthoringPage,
  /data\.preview !== true \|\| data\.persisted !== false/,
  'the sample-preview UI must verify the server no-persistence contract',
);
assert.doesNotMatch(
  newTaskAuthoringPage,
  /Replace (?:this question’s existing criteria|it with a generated one)\?/,
  'new-task generators must stage review candidates instead of confirm-and-replace',
);
assert.match(
  newTaskAuthoringPage,
  /exam-written-criteria[\s\S]+q\.criteria_text = criteria[\s\S]+q\.criteria_structured = row\._criteriaStructured/,
  'written in-class question criteria must survive the new-task payload with unchanged generated metadata',
);
assert.match(
  newTaskAuthoringPage,
  /Generate guideline for this part[\s\S]+\/api\/generate-marking-guideline[\s\S]+Review generated marking guideline/,
  'multi-part maths must support review-before-apply guideline generation',
);
assert.match(
  newTaskAuthoringPage,
  /Apply this mapping to all/,
  'new-task per-section mappings must offer an explicit bulk apply action',
);
assert.match(
  taskDetailAuthoringPage,
  /currentTask\.task_mode === 'feedback_task' \|\| currentTask\.task_mode === 'marked_task'/,
  'written criteria editing must remain available for marked tasks as well as feedback tasks',
);

console.log('Static invariants passed.');
