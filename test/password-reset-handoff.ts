import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import redeemPasswordReset from '../api/redeem-password-reset.js';
import {
  createPasswordResetHandoff,
  openPasswordResetHandoff,
  PASSWORD_RESET_HANDOFF_TTL_MS,
  PasswordResetHandoffError,
  resolvePasswordResetSiteOrigin,
} from '../lib/password-reset-handoff.js';

const secret = 'test-only-password-reset-secret-with-enough-entropy';
const supabaseUrl = 'https://project-ref.supabase.co';
const actionLink = `${supabaseUrl}/auth/v1/verify?token=one-time-secret&type=recovery&redirect_to=https%3A%2F%2Fproofready.app%2Freset.html`;
const now = Date.UTC(2026, 6, 31, 2, 0, 0);

const token = createPasswordResetHandoff(actionLink, secret, supabaseUrl, now);
assert.match(token, /^pr-reset-v1\.[A-Za-z0-9_-]+$/);
assert.equal(token.includes('one-time-secret'), false, 'handoff must not expose the recovery credential');
assert.equal(
  openPasswordResetHandoff(token, secret, supabaseUrl, now + 1_000),
  actionLink,
);

const tamperIndex = Math.floor(token.length / 2);
const changedCharacter = token[tamperIndex] === 'A' ? 'B' : 'A';
const tampered = token.slice(0, tamperIndex) + changedCharacter + token.slice(tamperIndex + 1);
assert.throws(
  () => openPasswordResetHandoff(tampered, secret, supabaseUrl, now + 1_000),
  PasswordResetHandoffError,
);
assert.throws(
  () => openPasswordResetHandoff(token, `${secret}-wrong`, supabaseUrl, now + 1_000),
  PasswordResetHandoffError,
);
assert.throws(
  () => openPasswordResetHandoff(
    token,
    secret,
    supabaseUrl,
    now + PASSWORD_RESET_HANDOFF_TTL_MS + 1,
  ),
  PasswordResetHandoffError,
);
assert.throws(
  () => createPasswordResetHandoff(
    'https://attacker.example/auth/v1/verify?token=secret&type=recovery',
    secret,
    supabaseUrl,
    now,
  ),
  PasswordResetHandoffError,
);
assert.throws(
  () => createPasswordResetHandoff(
    `${supabaseUrl}/auth/v1/verify?token=secret&type=magiclink`,
    secret,
    supabaseUrl,
    now,
  ),
  PasswordResetHandoffError,
);

assert.equal(
  resolvePasswordResetSiteOrigin('https://proofready.app', 'https://configured.example'),
  'https://proofready.app',
);
assert.equal(
  resolvePasswordResetSiteOrigin('https://attacker.example', 'https://configured.example'),
  'https://configured.example',
);
assert.equal(
  resolvePasswordResetSiteOrigin('javascript:alert(1)', undefined),
  'https://proofready.app',
);

function mockResponse() {
  const headers = new Map<string, string>();
  return {
    statusCode: 200,
    body: undefined as any,
    headersSent: false,
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
      return this;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(value: unknown) {
      this.body = value;
      this.headersSent = true;
      return this;
    },
    end() {
      this.headersSent = true;
      return this;
    },
    headers,
  };
}

const previousSupabaseUrl = process.env.SUPABASE_URL;
const previousHandoffSecret = process.env.PASSWORD_RESET_LINK_SECRET;
process.env.SUPABASE_URL = supabaseUrl;
process.env.PASSWORD_RESET_LINK_SECRET = secret;

try {
  // The deterministic token above is intentionally anchored to `now` so expiry
  // boundaries can be tested exactly. Use a fresh token for the endpoint path,
  // which validates against the real clock and must remain stable over time.
  const liveToken = createPasswordResetHandoff(actionLink, secret, supabaseUrl);
  const validResponse = mockResponse();
  await redeemPasswordReset(
    { method: 'POST', url: '/api/redeem-password-reset', headers: {}, body: { token: liveToken } } as any,
    validResponse as any,
  );
  assert.equal(validResponse.statusCode, 200);
  assert.deepEqual(validResponse.body, { redirectTo: actionLink });
  assert.equal(validResponse.headers.get('cache-control'), 'no-store, max-age=0');

  const invalidResponse = mockResponse();
  await redeemPasswordReset(
    { method: 'POST', url: '/api/redeem-password-reset', headers: {}, body: { token: 'invalid' } } as any,
    invalidResponse as any,
  );
  assert.equal(invalidResponse.statusCode, 400);
  assert.match(invalidResponse.body.error, /invalid or has expired/i);
} finally {
  if (previousSupabaseUrl === undefined) delete process.env.SUPABASE_URL;
  else process.env.SUPABASE_URL = previousSupabaseUrl;
  if (previousHandoffSecret === undefined) delete process.env.PASSWORD_RESET_LINK_SECRET;
  else process.env.PASSWORD_RESET_LINK_SECRET = previousHandoffSecret;
}

const requestResetSource = readFileSync(resolve('api/request-password-reset.ts'), 'utf8');
const handoffPageSource = readFileSync(resolve('public/reset-link.html'), 'utf8');
const browserAppSource = readFileSync(resolve('public/js/app.js'), 'utf8');

assert.match(requestResetSource, /createPasswordResetHandoff\(/);
assert.match(requestResetSource, /sendResetEmail\(resendKey, normalisedEmail, handoffLink\)/);
assert.doesNotMatch(requestResetSource, /sendResetEmail\(resendKey, normalisedEmail, link\)/);
assert.match(handoffPageSource, /onclick="continueReset\(\)"/);
assert.match(handoffPageSource, /fetch\(apiUrl\('\/api\/redeem-password-reset'\)/);
assert.match(
  browserAppSource,
  /Object Not Found Matching Id:\\d\+/,
  'browser Sentry must ignore the narrowly identified email-scanner rejection',
);

console.log('Password-reset handoff and crawler filtering checks passed.');
