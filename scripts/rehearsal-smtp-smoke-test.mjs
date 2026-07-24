#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const PROJECT_REF = 'ucshuzmgrsiktjzhhrdv';
const PROJECT_URL = `https://${PROJECT_REF}.supabase.co`;
const PREVIEW_URL =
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

const anonKey = readKeychain('legacy:anon');
const serviceKey = readKeychain('legacy:service_role');
const suffix = randomBytes(8).toString('hex');
// Resend reserves this domain for safe, simulated delivery tests.
const email = `delivered+proofready-sydney-${suffix}@resend.dev`;
const password = randomBytes(24).toString('base64url');

const admin = createClient(PROJECT_URL, serviceKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const publicClient = createClient(PROJECT_URL, anonKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

let temporaryUserId = '';
let resetRequestAccepted = false;
let temporaryUserDeleted = false;

try {
  const { data: created, error: createError } =
    await admin.auth.admin.createUser({
      email,
      email_confirm: true,
      password,
      user_metadata: { display_name: 'Sydney SMTP smoke test' },
    });

  if (createError) throw createError;
  temporaryUserId = created.user?.id ?? '';
  if (!temporaryUserId) {
    throw new Error('Supabase did not return a temporary user ID.');
  }

  const { error: resetError } = await publicClient.auth.resetPasswordForEmail(
    email,
    { redirectTo: `${PREVIEW_URL}/reset.html` },
  );
  if (resetError) throw resetError;
  resetRequestAccepted = true;
} finally {
  if (temporaryUserId) {
    const { error: deleteError } =
      await admin.auth.admin.deleteUser(temporaryUserId);
    if (deleteError) throw deleteError;
    temporaryUserDeleted = true;
  }
}

process.stdout.write(
  `${JSON.stringify(
    {
      simulated_resend_delivery_requested: true,
      supabase_recovery_request_accepted: resetRequestAccepted,
      temporary_user_deleted: temporaryUserDeleted,
    },
    null,
    2,
  )}\n`,
);
