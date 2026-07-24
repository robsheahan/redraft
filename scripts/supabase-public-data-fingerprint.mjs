#!/usr/bin/env node

/**
 * Hash every PostgREST-exposed public table without writing or printing row
 * contents. Source mode reads .env values; target mode reads a service-role key
 * from Keychain.
 *
 * Usage:
 *   node --env-file=.env.local scripts/supabase-public-data-fingerprint.mjs \
 *     /absolute/output.json
 *
 *   node scripts/supabase-public-data-fingerprint.mjs \
 *     /absolute/output.json <project-ref> <keychain-api-service>
 */

import {
  chmodSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { createClient } from '@supabase/supabase-js';

const [outputFile, projectRef, keychainService] = process.argv.slice(2);
if (!outputFile || !isAbsolute(outputFile)) {
  throw new Error('Pass an absolute output file.');
}
if ((projectRef && !keychainService) || (!projectRef && keychainService)) {
  throw new Error('Target mode requires both project ref and Keychain API service.');
}

let projectUrl;
let serviceKey;
if (projectRef) {
  projectUrl = `https://${projectRef}.supabase.co`;
  const keyResult = spawnSync(
    '/usr/bin/security',
    [
      'find-generic-password',
      '-a',
      'legacy:service_role',
      '-s',
      keychainService,
      '-w',
      '/Users/rob/Library/Keychains/login.keychain-db',
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  if (keyResult.status !== 0) {
    throw new Error(`Could not read service key: ${keyResult.stderr.trim()}`);
  }
  serviceKey = keyResult.stdout.trim();
} else {
  projectUrl = process.env.SUPABASE_URL;
  serviceKey = process.env.SUPABASE_SERVICE_KEY;
}
if (!projectUrl || !serviceKey) {
  throw new Error('Supabase URL and service key are required.');
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  }
  return value;
}

const openApiResponse = await fetch(`${projectUrl}/rest/v1/`, {
  headers: {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    Accept: 'application/openapi+json',
  },
});
if (!openApiResponse.ok) {
  throw new Error(`OpenAPI request failed with HTTP ${openApiResponse.status}.`);
}
const openApi = await openApiResponse.json();
const tables = Object.keys(openApi.paths || {})
  .filter((path) => /^\/[a-z_]+$/.test(path))
  .map((path) => path.slice(1))
  .sort();

const supabase = createClient(projectUrl, serviceKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const fingerprints = {};
for (const table of tables) {
  const rows = [];
  for (let offset = 0; ; offset += 1_000) {
    const { data, error } = await supabase
      .from(table)
      .select('*')
      .range(offset, offset + 999);
    if (error) throw new Error(`${table}: ${error.message}`);
    rows.push(...(data || []));
    if ((data || []).length < 1_000) break;
  }

  const canonicalRows = rows
    .map((row) => JSON.stringify(canonical(row)))
    .sort();
  fingerprints[table] = {
    rows: rows.length,
    sha256: createHash('sha256')
      .update(JSON.stringify(canonicalRows))
      .digest('hex'),
  };
}

const output = {
  captured_at: new Date().toISOString(),
  project_ref: new URL(projectUrl).hostname.split('.')[0],
  tables: fingerprints,
};
writeFileSync(outputFile, `${JSON.stringify(output, null, 2)}\n`, { mode: 0o600 });
chmodSync(outputFile, 0o600);
console.log(`Fingerprint captured for ${output.project_ref}: ${tables.length} tables.`);
