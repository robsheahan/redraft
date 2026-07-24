#!/usr/bin/env node

import { execFileSync } from 'node:child_process';

const PROJECT_REF = 'ucshuzmgrsiktjzhhrdv';
const MANAGEMENT_API = 'https://api.supabase.com/v1';
const KEYCHAIN_PATH = '/Users/rob/Library/Keychains/login.keychain-db';

function readManagementToken() {
  const stored = execFileSync(
    '/usr/bin/security',
    [
      'find-generic-password',
      '-s',
      'Supabase CLI',
      '-a',
      'supabase',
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
  if (stored.startsWith(base64Prefix)) {
    return Buffer.from(stored.slice(base64Prefix.length), 'base64').toString(
      'utf8',
    );
  }
  if (stored.startsWith(hexPrefix)) {
    return Buffer.from(stored.slice(hexPrefix.length), 'hex').toString('utf8');
  }
  return stored;
}

function sanitize(message) {
  return String(message)
    .replace(/4\/[A-Za-z0-9_.~+/=-]+/g, '<redacted-google-code>')
    .replace(/"(actor_id|user_id)":"[^"]*"/g, '"$1":"<redacted-user-id>"')
    .replace(/"actor_name":"[^"]*"/g, '"actor_name":"<redacted-name>"')
    .replace(
      /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
      '<redacted-email>',
    )
    .replace(
      /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
      '<redacted-ip>',
    )
    .replace(
      /\b(?:eyJ|ya29\.|sbp_)[A-Za-z0-9._-]+\b/g,
      '<redacted-token>',
    )
    .slice(0, 1_500);
}

const token = readManagementToken();
const end = new Date();
const start = new Date(end.getTime() - 60 * 60 * 1_000);
const sql =
  'select timestamp, event_message from auth_logs order by timestamp desc limit 50';

const query = new URLSearchParams({
  iso_timestamp_end: end.toISOString(),
  iso_timestamp_start: start.toISOString(),
  sql,
});

let response = await fetch(
  `${MANAGEMENT_API}/projects/${PROJECT_REF}/analytics/endpoints/logs.all?${query}`,
  {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  },
);

if (response.status === 404) {
  response = await fetch(
    `${MANAGEMENT_API}/projects/${PROJECT_REF}/analytics/endpoints/logs?${query}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  );
}

const text = await response.text();
let body = {};
try {
  body = text ? JSON.parse(text) : {};
} catch {
  body = {};
}

if (!response.ok) {
  throw new Error(`Auth log query failed with HTTP ${response.status}.`);
}

const rows = Array.isArray(body.result) ? body.result : [];
const relevant = rows
  .map((row) => ({
    message: sanitize(row.event_message ?? row.event_message_text ?? ''),
    timestamp: row.timestamp ?? null,
  }))
  .filter(({ message }) =>
    /error|exchange|oauth|callback|invalid|failed/i.test(message),
  )
  .slice(0, 20);

process.stdout.write(
  `${JSON.stringify(
    {
      queried_rows: rows.length,
      relevant_events: relevant,
    },
    null,
    2,
  )}\n`,
);
