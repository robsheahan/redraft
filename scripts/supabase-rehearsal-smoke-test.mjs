#!/usr/bin/env node

import { execFileSync } from 'node:child_process';

const PROJECT_REF = 'ucshuzmgrsiktjzhhrdv';
const PROJECT_URL = `https://${PROJECT_REF}.supabase.co`;
const SITE_URL =
  process.env.PROOFREADY_AUTH_SITE_URL ||
  'https://proofready-sydney-rehearsal.vercel.app';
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

async function checkedFetch(label, url, init = {}) {
  const response = await fetch(url, init);
  if (!response.ok) {
    throw new Error(`${label} failed with HTTP ${response.status}.`);
  }
  return response;
}

const anonKey = readKeychain('legacy:anon');
const serviceKey = readKeychain('legacy:service_role');

const authSettingsResponse = await checkedFetch(
  'Auth settings',
  `${PROJECT_URL}/auth/v1/settings`,
  {
    headers: {
      apikey: anonKey,
    },
  },
);
const authSettings = await authSettingsResponse.json();

const restResponse = await checkedFetch(
  'PostgREST',
  `${PROJECT_URL}/rest/v1/tasks?select=id&limit=1`,
  {
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
    },
  },
);
const restRows = await restResponse.json();

const storageResponse = await checkedFetch(
  'Storage',
  `${PROJECT_URL}/storage/v1/object/public/resources/walkthrough.mp4`,
  {
    method: 'HEAD',
  },
);

const oauthStart = await fetch(
  `${PROJECT_URL}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(`${SITE_URL}/auth.html`)}`,
  {
    headers: {
      apikey: anonKey,
    },
    redirect: 'manual',
  },
);
const googleLocation = oauthStart.headers.get('location');
if (!googleLocation) {
  throw new Error(`Google OAuth did not return a redirect (HTTP ${oauthStart.status}).`);
}

const googleUrl = new URL(googleLocation);
const googleResponse = await fetch(googleUrl, {
  redirect: 'follow',
  headers: {
    'User-Agent':
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/138 Safari/537.36',
  },
});
const googleBody = await googleResponse.text();
const redirectMismatch =
  /redirect_uri_mismatch|Error 400:\s*redirect_uri_mismatch/i.test(googleBody);

const result = {
  auth: {
    email_enabled: authSettings.external?.email === true,
    google_enabled: authSettings.external?.google === true,
    signup_disabled: authSettings.disable_signup === true,
  },
  database: {
    reachable: Array.isArray(restRows),
    sample_row_count: Array.isArray(restRows) ? restRows.length : null,
  },
  storage: {
    reachable: storageResponse.status === 200,
    content_length: Number(storageResponse.headers.get('content-length')),
    project_ref_header: storageResponse.headers.get('sb-project-ref'),
  },
  google_oauth: {
    supabase_redirect_status: oauthStart.status,
    provider_host: googleUrl.hostname,
    google_response_status: googleResponse.status,
    callback_authorized: !redirectMismatch && googleResponse.status < 400,
    redirect_uri_mismatch: redirectMismatch,
  },
};

process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
