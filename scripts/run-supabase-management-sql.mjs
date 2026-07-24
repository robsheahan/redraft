#!/usr/bin/env node

/**
 * Run an explicit SQL file through Supabase's privileged Management API.
 * Intended only when the short-lived CLI dump role is insufficient for
 * project-administration SQL such as post-cutover grant changes.
 *
 * Usage:
 *   node scripts/run-supabase-management-sql.mjs \
 *     <project-ref> <absolute-sql-file>
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';

const MANAGEMENT_API = 'https://api.supabase.com/v1';
const KEYCHAIN_PATH = '/Users/rob/Library/Keychains/login.keychain-db';
const [projectRef, sqlFile] = process.argv.slice(2);
if (
  !/^[a-z]{20}$/.test(projectRef ?? '') ||
  !sqlFile ||
  !isAbsolute(sqlFile) ||
  !existsSync(sqlFile)
) {
  throw new Error('Expected a 20-letter project ref and an existing absolute SQL file.');
}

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
let token = stored;
if (stored.startsWith(base64Prefix)) {
  token = Buffer.from(stored.slice(base64Prefix.length), 'base64').toString(
    'utf8',
  );
} else if (stored.startsWith(hexPrefix)) {
  token = Buffer.from(stored.slice(hexPrefix.length), 'hex').toString('utf8');
}
if (!/^sbp_(oauth_)?[a-f0-9]{40}$/.test(token)) {
  throw new Error('The Supabase CLI Keychain entry is missing or malformed.');
}

const response = await fetch(
  `${MANAGEMENT_API}/projects/${projectRef}/database/query`,
  {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      query: readFileSync(sqlFile, 'utf8'),
      read_only: false,
    }),
  },
);

if (!response.ok) {
  throw new Error(
    `Supabase Management SQL failed with HTTP ${response.status}.`,
  );
}

console.log(`Management SQL completed on project ${projectRef}.`);
