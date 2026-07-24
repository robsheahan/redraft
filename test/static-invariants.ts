import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function read(path: string): string {
  return readFileSync(resolve(root, path), 'utf8');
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

console.log('Static invariants passed.');
