#!/usr/bin/env node

/**
 * Capture a non-secret Supabase project inventory for migration comparison.
 *
 * Source mode reads SUPABASE_URL / SUPABASE_SERVICE_KEY.
 * Target mode reads a legacy service-role key from macOS Keychain.
 *
 * Usage:
 *   node --env-file=.env.local scripts/supabase-project-inventory.mjs \
 *     /absolute/output.json
 *
 *   node scripts/supabase-project-inventory.mjs \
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
  const keyResult = spawnSync('security', [
    'find-generic-password',
    '-a',
    'legacy:service_role',
    '-s',
    keychainService,
    '-w',
  ], { encoding: 'utf8' });
  if (keyResult.status !== 0) {
    throw new Error(`Could not read service key from Keychain: ${keyResult.stderr.trim()}`);
  }
  serviceKey = keyResult.stdout.trim();
} else {
  projectUrl = process.env.SUPABASE_URL;
  serviceKey = process.env.SUPABASE_SERVICE_KEY;
}
if (!projectUrl || !serviceKey) throw new Error('Supabase URL and service key are required.');

const supabase = createClient(projectUrl, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const openApiResponse = await fetch(`${projectUrl}/rest/v1/`, {
  headers: {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    Accept: 'application/openapi+json',
  },
});
if (!openApiResponse.ok) throw new Error(`OpenAPI inventory failed: ${openApiResponse.status}`);
const openApi = await openApiResponse.json();
const tables = Object.keys(openApi.paths || {})
  .filter((path) => /^\/[a-z_]+$/.test(path))
  .map((path) => path.slice(1))
  .sort();
const functions = Object.keys(openApi.paths || {})
  .filter((path) => path.startsWith('/rpc/'))
  .map((path) => path.slice(5))
  .sort();

const tableCounts = {};
await Promise.all(tables.map(async (table) => {
  const { count, error } = await supabase.from(table).select('*', {
    count: 'exact',
    head: true,
  });
  if (error) throw new Error(`${table}: ${error.message}`);
  tableCounts[table] = count;
}));

const users = [];
for (let page = 1; page <= 100; page += 1) {
  const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1_000 });
  if (error) throw error;
  const batch = data?.users || [];
  users.push(...batch);
  if (batch.length < 1_000) break;
}
const roles = {};
const providers = {};
for (const user of users) {
  const role = user.app_metadata?.role || '(unset)';
  const provider = user.app_metadata?.provider || '(unset)';
  roles[role] = (roles[role] || 0) + 1;
  providers[provider] = (providers[provider] || 0) + 1;
}

async function listObjects(bucket) {
  const output = [];
  const prefixes = [''];
  while (prefixes.length > 0) {
    const prefix = prefixes.shift();
    for (let offset = 0; ; offset += 1_000) {
      const { data, error } = await supabase.storage.from(bucket).list(prefix, {
        limit: 1_000,
        offset,
        sortBy: { column: 'name', order: 'asc' },
      });
      if (error) throw new Error(`${bucket}/${prefix}: ${error.message}`);
      const rows = data || [];
      for (const row of rows) {
        const path = prefix ? `${prefix}/${row.name}` : row.name;
        if (row.metadata == null) prefixes.push(path);
        else output.push(path);
      }
      if (rows.length < 1_000) break;
    }
  }
  return output.sort();
}

const { data: buckets, error: bucketError } = await supabase.storage.listBuckets();
if (bucketError) throw bucketError;
const storage = [];
for (const bucket of buckets || []) {
  const objects = await listObjects(bucket.id);
  const manifest = [];
  for (const path of objects) {
    const { data, error } = await supabase.storage.from(bucket.id).download(path);
    if (error) throw new Error(`${bucket.id}/${path}: ${error.message}`);
    const bytes = Buffer.from(await data.arrayBuffer());
    manifest.push({
      path,
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
  }
  storage.push({
    id: bucket.id,
    public: bucket.public,
    file_size_limit: bucket.file_size_limit,
    allowed_mime_types: bucket.allowed_mime_types,
    object_count: manifest.length,
    total_bytes: manifest.reduce((total, object) => total + object.size, 0),
    manifest_sha256: createHash('sha256').update(JSON.stringify(manifest)).digest('hex'),
  });
}

const inventory = {
  captured_at: new Date().toISOString(),
  project_ref: new URL(projectUrl).hostname.split('.')[0],
  tables: tableCounts,
  functions,
  auth: {
    users: users.length,
    roles,
    providers,
    missing_authoritative_role: roles['(unset)'] || 0,
  },
  storage: storage.sort((a, b) => a.id.localeCompare(b.id)),
};

writeFileSync(outputFile, `${JSON.stringify(inventory, null, 2)}\n`, { mode: 0o600 });
chmodSync(outputFile, 0o600);
console.log(`Inventory captured for ${inventory.project_ref}: ${tables.length} tables, ${users.length} users, ${storage.length} buckets.`);
