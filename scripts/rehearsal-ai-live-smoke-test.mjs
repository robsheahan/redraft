#!/usr/bin/env node

/**
 * Billable, rehearsal-only end-to-end AI check.
 *
 * Creates a temporary Sydney Auth user, calls the protected preview criteria
 * endpoint, then removes both the Auth user and its rate-limit log rows.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const PROJECT_REF = 'ucshuzmgrsiktjzhhrdv';
const PROJECT_URL = `https://${PROJECT_REF}.supabase.co`;
const DEPLOYMENT_URL =
  'https://redraft-i0gbzdrv6-robs-projects-8c2fff67.vercel.app';
const KEYCHAIN_SERVICE = 'proofready-supabase-sydney-rehearsal-api';
const KEYCHAIN_PATH = '/Users/rob/Library/Keychains/login.keychain-db';

function readKeychain(account) {
  return execFileSync(
    '/usr/bin/security',
    [
      'find-generic-password',
      '-s',
      KEYCHAIN_SERVICE,
      '-a',
      account,
      '-w',
      KEYCHAIN_PATH,
    ],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  ).trim();
}

async function supabaseRequest(url, key, init = {}) {
  const response = await fetch(url, {
    ...init,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
  });
  const text = await response.text();
  let body = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = {};
  }
  if (!response.ok) {
    throw new Error(`Supabase request failed with HTTP ${response.status}.`);
  }
  return body;
}

function callPreview(accessToken) {
  const payload = JSON.stringify({
    course: 'PDHPE',
    outcomes: [],
    question: 'Explain one way regular physical activity supports wellbeing.',
    title: 'Migration rehearsal smoke test',
    total_marks: 5,
  });
  const result = spawnSync(
    'vercel',
    [
      'curl',
      '/api/generate-criteria',
      '--deployment',
      DEPLOYMENT_URL,
      '--',
      '--silent',
      '--request',
      'POST',
      '--header',
      `Authorization: Bearer ${accessToken}`,
      '--header',
      'Content-Type: application/json',
      '--data',
      payload,
      '--write-out',
      '\n%{http_code}',
    ],
    {
      cwd: '/Users/rob/proofready',
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
      timeout: 180_000,
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `Preview AI request failed: ${(result.stderr || '').trim()}`,
    );
  }

  const lines = result.stdout.trim().split('\n');
  const status = Number(lines.pop());
  let body = {};
  try {
    body = JSON.parse(lines.join('\n'));
  } catch {
    body = {};
  }
  return { body, status };
}

const anonKey = readKeychain('legacy:anon');
const serviceKey = readKeychain('legacy:service_role');
const suffix = randomBytes(10).toString('hex');
const email = `codex-rehearsal-ai-${suffix}@example.invalid`;
const password = randomBytes(24).toString('base64url');

let userId = '';
let userDeleted = false;
let logRowsDeleted = false;

try {
  const created = await supabaseRequest(
    `${PROJECT_URL}/auth/v1/admin/users`,
    serviceKey,
    {
      method: 'POST',
      body: JSON.stringify({
        app_metadata: { role: 'teacher' },
        email,
        email_confirm: true,
        password,
        user_metadata: { display_name: 'Migration AI smoke test' },
      }),
    },
  );
  userId = created.id;

  const session = await supabaseRequest(
    `${PROJECT_URL}/auth/v1/token?grant_type=password`,
    anonKey,
    {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    },
  );

  const preview = callPreview(session.access_token);
  const criteria =
    typeof preview.body.criteria_text === 'string'
      ? preview.body.criteria_text
      : '';
  const generatedCriteria = Array.isArray(preview.body?.criteria_generation?.criteria)
    ? preview.body.criteria_generation.criteria
    : [];

  process.stdout.write(
    `${JSON.stringify(
      {
        preview_ai_status: preview.status,
        protected_teacher_route_accepted: preview.status !== 401 &&
          preview.status !== 403,
        generated_criteria_nonempty: criteria.trim().length > 0,
        generated_kind: preview.body?.rubric_kind ?? null,
        generated_structured_criteria: generatedCriteria.length,
        generated_marks_total: generatedCriteria.reduce(
          (total, criterion) => total + (
            Number.isInteger(criterion?.max_marks) ? criterion.max_marks : 0
          ),
          0,
        ),
        generated_without_fixed_grade_bands:
          !/(?:common grade scale|\bgrade\s+[a-e]\b|\bband\s+[a-e]\b|%)/i.test(criteria),
      },
      null,
      2,
    )}\n`,
  );
} finally {
  if (userId) {
    const logDelete = await fetch(
      `${PROJECT_URL}/rest/v1/api_call_log?user_id=eq.${encodeURIComponent(userId)}`,
      {
        method: 'DELETE',
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
        },
      },
    );
    logRowsDeleted = logDelete.ok;

    await supabaseRequest(
      `${PROJECT_URL}/auth/v1/admin/users/${encodeURIComponent(userId)}`,
      serviceKey,
      { method: 'DELETE' },
    );
    userDeleted = true;
  }

  process.stdout.write(
    `${JSON.stringify({
      temporary_rate_limit_rows_deleted: logRowsDeleted,
      temporary_user_deleted: userDeleted,
    })}\n`,
  );
}
