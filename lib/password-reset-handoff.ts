import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';

const TOKEN_PREFIX = 'pr-reset-v1';
const TOKEN_CONTEXT = Buffer.from('proofready:password-reset-handoff:v1', 'utf8');
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const MAX_TOKEN_LENGTH = 8_192;
const MAX_ACTION_LINK_LENGTH = 4_096;

export const PASSWORD_RESET_HANDOFF_TTL_MS = 60 * 60 * 1_000;

type HandoffPayload = {
  version: 1;
  actionLink: string;
  expiresAt: number;
};

export class PasswordResetHandoffError extends Error {
  constructor(message = 'Invalid or expired password-reset handoff') {
    super(message);
    this.name = 'PasswordResetHandoffError';
  }
}

function deriveKey(secret: string): Buffer {
  if (!secret || secret.length < 16) {
    throw new Error('Password-reset handoff secret is missing or too short');
  }
  return createHash('sha256')
    .update(TOKEN_CONTEXT)
    .update('\0')
    .update(secret)
    .digest();
}

function validateRecoveryActionLink(actionLink: string, supabaseUrl: string): string {
  if (!actionLink || actionLink.length > MAX_ACTION_LINK_LENGTH) {
    throw new PasswordResetHandoffError();
  }

  try {
    const action = new URL(actionLink);
    const expected = new URL(supabaseUrl);
    const hasRecoveryToken = action.searchParams.has('token')
      || action.searchParams.has('token_hash');

    if (
      action.origin !== expected.origin
      || action.pathname !== '/auth/v1/verify'
      || action.searchParams.get('type') !== 'recovery'
      || !hasRecoveryToken
    ) {
      throw new PasswordResetHandoffError();
    }
    return action.toString();
  } catch (error) {
    if (error instanceof PasswordResetHandoffError) throw error;
    throw new PasswordResetHandoffError();
  }
}

/**
 * Encrypt a Supabase one-time recovery URL before placing it in an email.
 *
 * Security scanners can safely inspect the resulting ProofReady URL: the
 * Supabase credential is authenticated ciphertext and is only decrypted by a
 * server-side POST after the user deliberately chooses Continue.
 */
export function createPasswordResetHandoff(
  actionLink: string,
  secret: string,
  supabaseUrl: string,
  now = Date.now(),
): string {
  const safeActionLink = validateRecoveryActionLink(actionLink, supabaseUrl);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(secret), iv);
  cipher.setAAD(TOKEN_CONTEXT);

  const payload: HandoffPayload = {
    version: 1,
    actionLink: safeActionLink,
    expiresAt: now + PASSWORD_RESET_HANDOFF_TTL_MS,
  };
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return `${TOKEN_PREFIX}.${Buffer.concat([iv, authTag, ciphertext]).toString('base64url')}`;
}

/**
 * Authenticate, decrypt and validate a handoff token.
 *
 * The recovery URL is also pinned to this deployment's Supabase origin and
 * verification path, so this endpoint cannot become an open redirect.
 */
export function openPasswordResetHandoff(
  token: string,
  secret: string,
  supabaseUrl: string,
  now = Date.now(),
): string {
  if (
    typeof token !== 'string'
    || token.length > MAX_TOKEN_LENGTH
    || !token.startsWith(`${TOKEN_PREFIX}.`)
  ) {
    throw new PasswordResetHandoffError();
  }

  try {
    const encoded = token.slice(TOKEN_PREFIX.length + 1);
    const packed = Buffer.from(encoded, 'base64url');
    if (packed.length <= IV_BYTES + AUTH_TAG_BYTES) {
      throw new PasswordResetHandoffError();
    }

    const iv = packed.subarray(0, IV_BYTES);
    const authTag = packed.subarray(IV_BYTES, IV_BYTES + AUTH_TAG_BYTES);
    const ciphertext = packed.subarray(IV_BYTES + AUTH_TAG_BYTES);
    const decipher = createDecipheriv('aes-256-gcm', deriveKey(secret), iv);
    decipher.setAAD(TOKEN_CONTEXT);
    decipher.setAuthTag(authTag);

    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString('utf8');
    const payload = JSON.parse(plaintext) as Partial<HandoffPayload>;

    if (
      payload.version !== 1
      || typeof payload.actionLink !== 'string'
      || typeof payload.expiresAt !== 'number'
      || !Number.isFinite(payload.expiresAt)
      || payload.expiresAt <= now
    ) {
      throw new PasswordResetHandoffError();
    }

    return validateRecoveryActionLink(payload.actionLink, supabaseUrl);
  } catch (error) {
    if (error instanceof PasswordResetHandoffError) throw error;
    throw new PasswordResetHandoffError();
  }
}

/**
 * Prefer the request origin only when it is one of ProofReady's known origins
 * or exactly matches the trusted deployment setting. This prevents a forged
 * Origin header from steering recovery emails to an attacker-controlled site.
 */
export function resolvePasswordResetSiteOrigin(
  requestOrigin: string | undefined,
  configuredOrigin: string | undefined,
): string {
  const normalise = (value: string | undefined): string | null => {
    if (!value) return null;
    try {
      const parsed = new URL(value);
      const localHttp = parsed.protocol === 'http:'
        && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
      if (parsed.protocol !== 'https:' && !localHttp) return null;
      return parsed.origin;
    } catch {
      return null;
    }
  };

  const fallback = normalise(configuredOrigin) || 'https://proofready.app';
  const requested = normalise(requestOrigin);
  const allowed = new Set([
    'https://proofready.app',
    'https://www.proofready.app',
    'http://localhost:3000',
    'http://localhost:5173',
    fallback,
  ]);

  return requested && allowed.has(requested) ? requested : fallback;
}

export function passwordResetHandoffSecret(env: NodeJS.ProcessEnv = process.env): string {
  // A dedicated secret gives clean key separation. Falling back to the
  // server-only service-role key keeps existing deployments working without a
  // coordinated environment-variable rollout.
  const secret = env.PASSWORD_RESET_LINK_SECRET || env.SUPABASE_SERVICE_KEY;
  if (!secret) throw new Error('PASSWORD_RESET_LINK_SECRET or SUPABASE_SERVICE_KEY is required');
  return secret;
}
