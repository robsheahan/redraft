#!/usr/bin/env node

/**
 * Post-cutover production acceptance check.
 *
 * Verifies the public browser bundle, health, CORS, anonymous rejection,
 * Sydney-issued authentication, protected APIs, public Storage, and one
 * billable protected AI request. All temporary rows/users are removed.
 */

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

const SOURCE_PROJECT_REF = 'jcxcbqsxshlwwvxlyyfd';
const TARGET_PROJECT_REF = 'ucshuzmgrsiktjzhhrdv';
const PROJECT_URL = `https://${TARGET_PROJECT_REF}.supabase.co`;
const SITE_URL =
  process.env.PROOFREADY_SMOKE_SITE_URL || 'https://proofready.app';
const API_URL =
  process.env.PROOFREADY_SMOKE_API_URL || 'https://api.proofready.app';
const REQUEST_ORIGIN = 'https://proofready.app';
const KEYCHAIN_SERVICE = 'proofready-supabase-sydney-rehearsal-api';
const KEYCHAIN_PATH = '/Users/rob/Library/Keychains/login.keychain-db';
const VERCEL_AUTH_PATH =
  '/Users/rob/Library/Application Support/com.vercel.cli/auth.json';
const VERCEL_PROJECT_PATH = '/Users/rob/proofready/.vercel/project.json';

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

async function body(response) {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { text };
  }
}

async function getVercelBypassToken() {
  const auth = JSON.parse(readFileSync(VERCEL_AUTH_PATH, 'utf8'));
  const link = JSON.parse(readFileSync(VERCEL_PROJECT_PATH, 'utf8'));
  const response = await fetch(
    `https://api.vercel.com/v9/projects/${encodeURIComponent(link.projectId)}?teamId=${encodeURIComponent(link.orgId)}`,
    {
      headers: {
        Authorization: `Bearer ${auth.token}`,
      },
    },
  );
  if (!response.ok) {
    throw new Error(`Vercel project lookup failed with HTTP ${response.status}.`);
  }
  const project = await response.json();
  const tokens = project.protectionBypass || {};
  const token = Object.keys(tokens).find(
    (candidate) => tokens[candidate]?.scope === 'automation-bypass',
  );
  if (!token) {
    throw new Error('No Vercel automation-bypass token is configured.');
  }
  return token;
}

const protectedDeployment =
  new URL(SITE_URL).hostname.endsWith('.vercel.app');
const bypassToken = protectedDeployment
  ? await getVercelBypassToken()
  : '';
const deploymentHeaders = () =>
  bypassToken
    ? { 'x-vercel-protection-bypass': bypassToken }
    : {};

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
  const parsed = await body(response);
  if (!response.ok) {
    throw new Error(`Supabase request failed with HTTP ${response.status}.`);
  }
  return parsed;
}

async function apiRequest(path, init = {}) {
  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      Origin: REQUEST_ORIGIN,
      ...deploymentHeaders(),
      ...init.headers,
    },
  });
  return {
    body: await body(response),
    cors: response.headers.get('access-control-allow-origin'),
    status: response.status,
  };
}

const anonKey = readKeychain('legacy:anon');
const serviceKey = readKeychain('legacy:service_role');
const suffix = randomBytes(10).toString('hex');
const email = `codex-production-sydney-${suffix}@example.invalid`;
const password = randomBytes(24).toString('base64url');

let userId = '';
let temporaryUserDeleted = false;
let temporaryRateLimitRowsDeleted = false;

try {
  const [healthResponse, appResponse, indexResponse, storageResponse] =
    await Promise.all([
      fetch(`${API_URL}/health`, {
        headers: {
          Origin: REQUEST_ORIGIN,
          ...deploymentHeaders(),
        },
      }),
      fetch(`${SITE_URL}/js/app.js`, {
        cache: 'no-store',
        headers: deploymentHeaders(),
      }),
      fetch(`${SITE_URL}/`, {
        cache: 'no-store',
        headers: deploymentHeaders(),
      }),
      fetch(
        `${PROJECT_URL}/storage/v1/object/public/resources/walkthrough.mp4`,
        { method: 'HEAD' },
      ),
    ]);
  const health = await body(healthResponse);
  const appSource = await appResponse.text();
  const indexSource = await indexResponse.text();

  const anonymousClass = await apiRequest('/api/class');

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
        user_metadata: { display_name: 'Production Sydney smoke test' },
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
  const authorization = `Bearer ${session.access_token}`;

  const [classResponse, meResponse] = await Promise.all([
    apiRequest('/api/class', {
      headers: { Authorization: authorization },
    }),
    apiRequest('/api/me?resource=teacher-markbook', {
      headers: { Authorization: authorization },
    }),
  ]);

  const criteriaResponse = await apiRequest('/api/generate-criteria', {
    method: 'POST',
    headers: {
      Authorization: authorization,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      course: 'PDHPE',
      outcomes: [],
      question: 'Explain one way regular physical activity supports wellbeing.',
      title: 'Sydney production cutover smoke test',
      total_marks: 5,
    }),
  });
  const criteria =
    typeof criteriaResponse.body.criteria_text === 'string'
      ? criteriaResponse.body.criteria_text
      : '';
  const generatedCriteria = Array.isArray(criteriaResponse.body?.criteria_generation?.criteria)
    ? criteriaResponse.body.criteria_generation.criteria
    : [];
  const generatedCriteriaMarks = generatedCriteria.reduce(
    (total, criterion) => total + (
      Number.isInteger(criterion?.max_marks) ? criterion.max_marks : 0
    ),
    0,
  );

  const result = {
    health: {
      status: healthResponse.status,
      ok: health.ok === true,
      environment: health.env ?? null,
    },
    browser_bundle: {
      app_status: appResponse.status,
      index_status: indexResponse.status,
      contains_sydney_ref: appSource.includes(TARGET_PROJECT_REF),
      excludes_tokyo_ref:
        !appSource.includes(SOURCE_PROJECT_REF) &&
        !indexSource.includes(SOURCE_PROJECT_REF),
      public_resource_points_to_sydney:
        indexSource.includes(
          `https://${TARGET_PROJECT_REF}.supabase.co/storage/`,
        ),
    },
    anonymous_auth_rejection: {
      class_status: anonymousClass.status,
      rejected: [401, 403].includes(anonymousClass.status),
    },
    authenticated_api: {
      class_status: classResponse.status,
      me_status: meResponse.status,
      cors_origin: classResponse.cors,
      sydney_token_accepted:
        classResponse.status === 200 && meResponse.status === 200,
    },
    storage: {
      status: storageResponse.status,
      reachable: storageResponse.status === 200,
      project_ref_header: storageResponse.headers.get('sb-project-ref'),
    },
    ai: {
      status: criteriaResponse.status,
      generated_nonempty: criteria.trim().length > 0,
      generated_kind: criteriaResponse.body?.rubric_kind ?? null,
      generated_structured_criteria: generatedCriteria.length,
      generated_marks_total: generatedCriteriaMarks,
      generated_without_fixed_grade_bands:
        !/(?:common grade scale|\bgrade\s+[a-e]\b|\bband\s+[a-e]\b|%)/i.test(criteria),
    },
  };

  const allPassed =
    result.health.status === 200 &&
    result.health.ok &&
    result.health.environment === 'production' &&
    result.browser_bundle.app_status === 200 &&
    result.browser_bundle.index_status === 200 &&
    result.browser_bundle.contains_sydney_ref &&
    result.browser_bundle.excludes_tokyo_ref &&
    result.browser_bundle.public_resource_points_to_sydney &&
    result.anonymous_auth_rejection.rejected &&
    result.authenticated_api.sydney_token_accepted &&
    result.authenticated_api.cors_origin === REQUEST_ORIGIN &&
    result.storage.reachable &&
    result.storage.project_ref_header === TARGET_PROJECT_REF &&
    result.ai.status === 200 &&
    result.ai.generated_nonempty &&
    result.ai.generated_kind === 'success_criteria' &&
    result.ai.generated_structured_criteria >= 1 &&
    result.ai.generated_marks_total === 5 &&
    result.ai.generated_without_fixed_grade_bands;

  process.stdout.write(`${JSON.stringify({ ...result, all_passed: allPassed }, null, 2)}\n`);
  if (!allPassed) process.exitCode = 1;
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
    temporaryRateLimitRowsDeleted = logDelete.ok;

    await supabaseRequest(
      `${PROJECT_URL}/auth/v1/admin/users/${encodeURIComponent(userId)}`,
      serviceKey,
      { method: 'DELETE' },
    );
    temporaryUserDeleted = true;
  }

  process.stdout.write(
    `${JSON.stringify({
      temporary_rate_limit_rows_deleted: temporaryRateLimitRowsDeleted,
      temporary_user_deleted: temporaryUserDeleted,
    })}\n`,
  );
}
