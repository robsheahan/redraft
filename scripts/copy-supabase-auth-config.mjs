#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const MANAGEMENT_API = 'https://api.supabase.com/v1';
const KEYCHAIN_PATH = '/Users/rob/Library/Keychains/login.keychain-db';
const KEYCHAIN_SERVICE = 'Supabase CLI';
const KEYCHAIN_ACCOUNT = 'supabase';

const SOURCE_REF_PATTERN = /^[a-z]{20}$/;

const CORE_FIELDS = [
  'disable_signup',
  'external_anonymous_users_enabled',
  'external_email_enabled',
  'external_phone_enabled',
  'jwt_exp',
  'mailer_allow_unverified_email_sign_ins',
  'mailer_autoconfirm',
  'mailer_notifications_email_changed_enabled',
  'mailer_notifications_identity_linked_enabled',
  'mailer_notifications_identity_unlinked_enabled',
  'mailer_notifications_mfa_factor_enrolled_enabled',
  'mailer_notifications_mfa_factor_unenrolled_enabled',
  'mailer_notifications_password_changed_enabled',
  'mailer_notifications_phone_changed_enabled',
  'mailer_otp_exp',
  'mailer_otp_length',
  'mailer_secure_email_change_enabled',
  'mfa_max_enrolled_factors',
  'mfa_phone_enroll_enabled',
  'mfa_phone_max_frequency',
  'mfa_phone_otp_length',
  'mfa_phone_template',
  'mfa_phone_verify_enabled',
  'mfa_totp_enroll_enabled',
  'mfa_totp_verify_enabled',
  'mfa_webauthn_enroll_enabled',
  'mfa_webauthn_verify_enabled',
  'oauth_server_allow_dynamic_registration',
  'oauth_server_enabled',
  'password_hibp_enabled',
  'password_min_length',
  'password_required_characters',
  'rate_limit_anonymous_users',
  'rate_limit_email_sent',
  'rate_limit_otp',
  'rate_limit_sms_sent',
  'rate_limit_token_refresh',
  'rate_limit_verify',
  'rate_limit_web3',
  'refresh_token_rotation_enabled',
  'security_manual_linking_enabled',
  'security_refresh_token_reuse_interval',
  'security_update_password_require_reauthentication',
  'sessions_inactivity_timeout',
  'sessions_single_per_user',
  'sessions_tags',
  'sessions_timebox',
  'sms_autoconfirm',
  'sms_max_frequency',
  'sms_otp_exp',
  'sms_otp_length',
  'sms_template',
];

const GOOGLE_FIELDS = [
  'external_google_additional_client_ids',
  'external_google_client_id',
  'external_google_email_optional',
  'external_google_enabled',
  'external_google_secret',
  'external_google_skip_nonce_check',
];

const MAILER_CONTENT_FIELDS = [
  'mailer_subjects_confirmation',
  'mailer_subjects_email_change',
  'mailer_subjects_email_changed_notification',
  'mailer_subjects_identity_linked_notification',
  'mailer_subjects_identity_unlinked_notification',
  'mailer_subjects_invite',
  'mailer_subjects_magic_link',
  'mailer_subjects_mfa_factor_enrolled_notification',
  'mailer_subjects_mfa_factor_unenrolled_notification',
  'mailer_subjects_password_changed_notification',
  'mailer_subjects_phone_changed_notification',
  'mailer_subjects_reauthentication',
  'mailer_subjects_recovery',
  'mailer_templates_confirmation_content',
  'mailer_templates_email_change_content',
  'mailer_templates_email_changed_notification_content',
  'mailer_templates_identity_linked_notification_content',
  'mailer_templates_identity_unlinked_notification_content',
  'mailer_templates_invite_content',
  'mailer_templates_magic_link_content',
  'mailer_templates_mfa_factor_enrolled_notification_content',
  'mailer_templates_mfa_factor_unenrolled_notification_content',
  'mailer_templates_password_changed_notification_content',
  'mailer_templates_phone_changed_notification_content',
  'mailer_templates_reauthentication_content',
  'mailer_templates_recovery_content',
];

const SMTP_FIELDS = [
  'smtp_admin_email',
  'smtp_host',
  'smtp_max_frequency',
  'smtp_pass',
  'smtp_port',
  'smtp_sender_name',
  'smtp_user',
];

const COPIED_FIELDS = [
  ...CORE_FIELDS,
  ...GOOGLE_FIELDS,
  ...MAILER_CONTENT_FIELDS,
  ...SMTP_FIELDS,
];

function parseArgs(argv) {
  const parsed = {
    apply: false,
    sourceRef: '',
    targetSiteUrl: '',
    targetRef: '',
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--apply') {
      parsed.apply = true;
    } else if (arg === '--source-ref') {
      parsed.sourceRef = argv[index + 1] ?? '';
      index += 1;
    } else if (arg === '--target-ref') {
      parsed.targetRef = argv[index + 1] ?? '';
      index += 1;
    } else if (arg === '--target-site-url') {
      parsed.targetSiteUrl = argv[index + 1] ?? '';
      index += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  for (const [label, value] of [
    ['source ref', parsed.sourceRef],
    ['target ref', parsed.targetRef],
  ]) {
    if (!SOURCE_REF_PATTERN.test(value)) {
      throw new Error(`Invalid ${label}: expected a 20-letter project ref.`);
    }
  }

  if (parsed.sourceRef === parsed.targetRef) {
    throw new Error('Source and target refs must be different.');
  }

  if (parsed.targetSiteUrl) {
    const url = new URL(parsed.targetSiteUrl);
    if (url.protocol !== 'https:' || url.pathname !== '/') {
      throw new Error(
        '--target-site-url must be an HTTPS origin without a path.',
      );
    }
    parsed.targetSiteUrl = url.origin;
  }

  return parsed;
}

function readManagementToken() {
  const storedValue = execFileSync(
    '/usr/bin/security',
    [
      'find-generic-password',
      '-s',
      KEYCHAIN_SERVICE,
      '-a',
      KEYCHAIN_ACCOUNT,
      '-w',
      KEYCHAIN_PATH,
    ],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  ).trim();

  const base64Prefix = 'go-keyring-base64:';
  const hexPrefix = 'go-keyring-encoded:';
  let token = storedValue;

  if (storedValue.startsWith(base64Prefix)) {
    token = Buffer.from(storedValue.slice(base64Prefix.length), 'base64').toString(
      'utf8',
    );
  } else if (storedValue.startsWith(hexPrefix)) {
    token = Buffer.from(storedValue.slice(hexPrefix.length), 'hex').toString(
      'utf8',
    );
  }

  if (!/^sbp_(oauth_)?[a-f0-9]{40}$/.test(token)) {
    throw new Error('The Supabase CLI Keychain entry is missing or malformed.');
  }

  return token;
}

async function managementRequest(token, path, init = {}) {
  const response = await fetch(`${MANAGEMENT_API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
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
    const message =
      typeof body.message === 'string'
        ? body.message
        : `Management API request failed with HTTP ${response.status}.`;
    throw new Error(message);
  }

  return body;
}

function isMaskedSecret(value) {
  if (typeof value !== 'string' || value.length === 0) return true;
  return (
    /^\*+$/.test(value) ||
    /^<.*>$/.test(value) ||
    value === 'REDACTED' ||
    // Supabase returns configured secrets as SHA-256 digests. They are useful
    // for config diffing but cannot be reused as the actual secret in another
    // project.
    /^[a-f0-9]{64}$/i.test(value)
  );
}

function equalValue(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function secretReplacementStatus(sourceValue, targetValue) {
  const isDigest = (value) =>
    typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);

  if (!isDigest(sourceValue) || !isDigest(targetValue)) {
    return 'unknown';
  }

  const digestOfAccidentallyCopiedDigest = createHash('sha256')
    .update(sourceValue)
    .digest('hex');

  return targetValue === digestOfAccidentallyCopiedDigest
    ? 'still_invalid_copied_digest'
    : 'replaced_since_invalid_copy';
}

function availableValue(config, field) {
  return Object.prototype.hasOwnProperty.call(config, field) && config[field] !== null;
}

function buildPatch(source, target) {
  const patch = {};
  const skippedSecrets = [];

  for (const field of COPIED_FIELDS) {
    if (!availableValue(source, field)) continue;

    if (['external_google_secret', 'smtp_pass'].includes(field)) {
      if (isMaskedSecret(source[field])) {
        skippedSecrets.push(field);
        continue;
      }

      // The Management API may return stored secrets in a transformed form.
      // Once a target secret is present, compare its surrounding provider/SMTP
      // configuration instead of repeatedly replacing the secret.
      if (typeof target[field] === 'string' && target[field].length > 0) {
        continue;
      }
    }

    if (!equalValue(source[field], target[field])) {
      patch[field] = source[field];
    }
  }

  return { patch, skippedSecrets };
}

function summarize(source, target, patch, skippedSecrets, applied) {
  const providerEnabled = (config, provider) =>
    config[`external_${provider}_enabled`] === true;

  const sourceRedirects =
    typeof source.uri_allow_list === 'string' && source.uri_allow_list.length > 0
      ? source.uri_allow_list.split(',').filter(Boolean).length
      : 0;

  const smtpConfigured =
    typeof source.smtp_host === 'string' && source.smtp_host.trim().length > 0;

  return {
    mode: applied ? 'applied' : 'inspection',
    copied_field_changes: Object.keys(patch).length,
    source: {
      email_enabled: providerEnabled(source, 'email'),
      email_confirmation_required: source.mailer_autoconfirm === false,
      google_enabled: providerEnabled(source, 'google'),
      google_client_id_present:
        typeof source.external_google_client_id === 'string' &&
        source.external_google_client_id.length > 0,
      google_secret_copyable: !isMaskedSecret(source.external_google_secret),
      custom_smtp_configured: smtpConfigured,
      smtp_host: smtpConfigured ? source.smtp_host : null,
      smtp_password_copyable: !isMaskedSecret(source.smtp_pass),
      redirect_allow_list_entries: sourceRedirects,
      site_url: source.site_url ?? null,
    },
    target_after_request: {
      email_enabled: providerEnabled(target, 'email'),
      email_confirmation_required: target.mailer_autoconfirm === false,
      google_enabled: providerEnabled(target, 'google'),
      google_secret_status: secretReplacementStatus(
        source.external_google_secret,
        target.external_google_secret,
      ),
      smtp_password_status: secretReplacementStatus(
        source.smtp_pass,
        target.smtp_pass,
      ),
    },
    deliberately_deferred: args.targetSiteUrl
      ? []
      : ['site_url', 'uri_allow_list'],
    skipped_masked_secrets: skippedSecrets,
    google_callback_to_authorize:
      `https://${args.targetRef}.supabase.co/auth/v1/callback`,
  };
}

const args = parseArgs(process.argv.slice(2));
const token = readManagementToken();

const [source, originalTarget] = await Promise.all([
  managementRequest(token, `/projects/${args.sourceRef}/config/auth`),
  managementRequest(token, `/projects/${args.targetRef}/config/auth`),
]);

const { patch, skippedSecrets } = buildPatch(source, originalTarget);
if (args.targetSiteUrl) {
  if (originalTarget.site_url !== args.targetSiteUrl) {
    patch.site_url = args.targetSiteUrl;
  }
  const targetAllowList = `${args.targetSiteUrl}/**`;
  if (originalTarget.uri_allow_list !== targetAllowList) {
    patch.uri_allow_list = targetAllowList;
  }
}

let finalTarget = originalTarget;
if (args.apply && Object.keys(patch).length > 0) {
  finalTarget = await managementRequest(
    token,
    `/projects/${args.targetRef}/config/auth`,
    {
      method: 'PATCH',
      body: JSON.stringify(patch),
    },
  );
}

const remaining = buildPatch(source, finalTarget);
if (args.targetSiteUrl) {
  if (finalTarget.site_url !== args.targetSiteUrl) {
    remaining.patch.site_url = args.targetSiteUrl;
  }
  const targetAllowList = `${args.targetSiteUrl}/**`;
  if (finalTarget.uri_allow_list !== targetAllowList) {
    remaining.patch.uri_allow_list = targetAllowList;
  }
}
const summary = summarize(
  source,
  finalTarget,
  patch,
  skippedSecrets,
  args.apply,
);
summary.remaining_copyable_differences = Object.keys(remaining.patch).length;
summary.remaining_copyable_fields = Object.keys(remaining.patch);

process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
