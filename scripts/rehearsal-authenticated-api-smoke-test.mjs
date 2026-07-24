#!/usr/bin/env node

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
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = {};
    }
  }

  if (!response.ok) {
    throw new Error(`Supabase request failed with HTTP ${response.status}.`);
  }

  return body;
}

function callProtectedPreview(accessToken) {
  const result = spawnSync(
    'vercel',
    [
      'curl',
      '/api/class',
      '--deployment',
      DEPLOYMENT_URL,
      '--',
      '--silent',
      '--header',
      `Authorization: Bearer ${accessToken}`,
      '--write-out',
      '\n%{http_code}',
    ],
    {
      cwd: '/Users/rob/proofready',
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
    },
  );

  if (result.status !== 0) {
    throw new Error(
      `Authenticated preview request failed: ${(result.stderr || '').trim()}`,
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
const email = `codex-rehearsal-${suffix}@example.invalid`;
const password = randomBytes(24).toString('base64url');

let userId = '';
let deleted = false;

try {
  const created = await supabaseRequest(
    `${PROJECT_URL}/auth/v1/admin/users`,
    serviceKey,
    {
      method: 'POST',
      body: JSON.stringify({
        app_metadata: { role: 'student' },
        email,
        email_confirm: true,
        password,
        user_metadata: { display_name: 'Migration smoke test' },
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

  const preview = callProtectedPreview(session.access_token);
  const returnedClassLists =
    Array.isArray(preview.body.owned) && Array.isArray(preview.body.joined);

  process.stdout.write(
    `${JSON.stringify(
      {
        auth_user_created: Boolean(userId),
        password_login_succeeded: Boolean(session.access_token),
        preview_api_status: preview.status,
        preview_api_accepted_sydney_token: preview.status === 200,
        preview_api_returned_class_lists: returnedClassLists,
      },
      null,
      2,
    )}\n`,
  );
} finally {
  if (userId) {
    await supabaseRequest(
      `${PROJECT_URL}/auth/v1/admin/users/${encodeURIComponent(userId)}`,
      serviceKey,
      { method: 'DELETE' },
    );
    deleted = true;
  }
  process.stdout.write(`${JSON.stringify({ temporary_user_deleted: deleted })}\n`);
}
