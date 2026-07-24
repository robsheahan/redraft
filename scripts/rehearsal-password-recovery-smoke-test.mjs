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
const email = `codex-rehearsal-recovery-${suffix}@example.invalid`;
const originalPassword = randomBytes(24).toString('base64url');
const replacementPassword = randomBytes(24).toString('base64url');
const redirectTo = `${PREVIEW_URL}/reset.html`;

const clientOptions = {
  auth: {
    autoRefreshToken: false,
    detectSessionInUrl: false,
    persistSession: false,
  },
};
const admin = createClient(PROJECT_URL, serviceKey, clientOptions);
const recoveryClient = createClient(PROJECT_URL, anonKey, clientOptions);

let temporaryUserId = '';
let temporaryUserDeleted = false;
let recoveryLinkRedirectedToResetPage = false;
let recoverySessionEstablished = false;
let passwordUpdated = false;
let replacementPasswordLoginSucceeded = false;

try {
  const { data: created, error: createError } =
    await admin.auth.admin.createUser({
      email,
      email_confirm: true,
      password: originalPassword,
      user_metadata: { display_name: 'Sydney recovery smoke test' },
    });
  if (createError) throw createError;
  temporaryUserId = created.user?.id ?? '';
  if (!temporaryUserId) {
    throw new Error('Supabase did not return a temporary user ID.');
  }

  const { data: generated, error: generateError } =
    await admin.auth.admin.generateLink({
      type: 'recovery',
      email,
      options: { redirectTo },
    });
  if (generateError) throw generateError;

  const actionLink = generated.properties?.action_link;
  if (!actionLink) {
    throw new Error('Supabase did not return a recovery action link.');
  }

  const verificationResponse = await fetch(actionLink, {
    redirect: 'manual',
  });
  if (![302, 303].includes(verificationResponse.status)) {
    throw new Error(
      `Recovery verification returned HTTP ${verificationResponse.status}.`,
    );
  }

  const location = verificationResponse.headers.get('location');
  if (!location) {
    throw new Error('Recovery verification did not return a redirect.');
  }

  const recoveryUrl = new URL(location, actionLink);
  const expectedOrigin = new URL(PREVIEW_URL).origin;
  recoveryLinkRedirectedToResetPage =
    recoveryUrl.origin === expectedOrigin &&
    recoveryUrl.pathname === '/reset.html';
  if (!recoveryLinkRedirectedToResetPage) {
    throw new Error('Recovery verification did not redirect to preview reset.html.');
  }

  const hash = new URLSearchParams(recoveryUrl.hash.replace(/^#/, ''));
  const accessToken = hash.get('access_token');
  const refreshToken = hash.get('refresh_token');
  if (!accessToken || !refreshToken || hash.get('type') !== 'recovery') {
    throw new Error('Recovery redirect did not contain a recovery session.');
  }

  const { error: sessionError } = await recoveryClient.auth.setSession({
    access_token: accessToken,
    refresh_token: refreshToken,
  });
  if (sessionError) throw sessionError;
  recoverySessionEstablished = true;

  const { error: updateError } = await recoveryClient.auth.updateUser({
    password: replacementPassword,
  });
  if (updateError) throw updateError;
  passwordUpdated = true;

  await recoveryClient.auth.signOut();
  const loginClient = createClient(PROJECT_URL, anonKey, clientOptions);
  const { data: login, error: loginError } =
    await loginClient.auth.signInWithPassword({
      email,
      password: replacementPassword,
    });
  if (loginError) throw loginError;
  replacementPasswordLoginSucceeded = Boolean(login.session?.access_token);
  await loginClient.auth.signOut();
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
      recovery_link_redirected_to_preview_reset_page:
        recoveryLinkRedirectedToResetPage,
      recovery_session_established: recoverySessionEstablished,
      password_updated: passwordUpdated,
      replacement_password_login_succeeded: replacementPasswordLoginSucceeded,
      temporary_user_deleted: temporaryUserDeleted,
    },
    null,
    2,
  )}\n`,
);
