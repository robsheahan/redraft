#!/usr/bin/env node

/**
 * Atomically replace the restorable Auth, public, and Storage metadata rows in
 * an existing rehearsal project with a final Supabase data-only dump.
 *
 * The COPY table list is derived from the dump using strict identifier rules.
 * Schema, project configuration, secrets, migrations, and cron jobs remain
 * intact. If truncate or COPY fails, PostgreSQL rolls the whole operation back.
 *
 * Usage:
 *   node scripts/restore-supabase-final-data.mjs \
 *     <project-ref> <keychain-db-service> <absolute-data.sql>
 */

import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { isAbsolute } from 'node:path';

const [projectRef, keychainService, dataFile] = process.argv.slice(2);
if (
  !/^[a-z]{20}$/.test(projectRef ?? '') ||
  !keychainService ||
  !dataFile ||
  !isAbsolute(dataFile) ||
  !existsSync(dataFile)
) {
  throw new Error(
    'Expected a 20-letter project ref, Keychain database service, and existing absolute data.sql.',
  );
}

const dataSql = readFileSync(dataFile, 'utf8');
const copyPattern = /^COPY "([a-z_]+)"\."([a-z0-9_]+)" /gm;
const allowedSchemas = new Set(['auth', 'public', 'storage']);
const tables = [];
for (const match of dataSql.matchAll(copyPattern)) {
  const [, schema, table] = match;
  if (!allowedSchemas.has(schema)) {
    throw new Error(`Unexpected COPY schema in final dump: ${schema}.`);
  }
  tables.push(`"${schema}"."${table}"`);
}

const uniqueTables = [...new Set(tables)];
for (const required of [
  '"auth"."users"',
  '"public"."tasks"',
  '"storage"."buckets"',
  '"storage"."objects"',
]) {
  if (!uniqueTables.includes(required)) {
    throw new Error(`Final dump is missing required table ${required}.`);
  }
}
if (uniqueTables.length < 30) {
  throw new Error(`Final dump contains only ${uniqueTables.length} COPY tables.`);
}

const passwordResult = spawnSync(
  '/usr/bin/security',
  [
    'find-generic-password',
    '-a',
    'postgres',
    '-s',
    keychainService,
    '-w',
    '/Users/rob/Library/Keychains/login.keychain-db',
  ],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
);
if (passwordResult.status !== 0) {
  throw new Error(`Could not read target database password: ${passwordResult.stderr.trim()}`);
}

const resetSql =
  `SET session_replication_role = replica; ` +
  `TRUNCATE TABLE ${uniqueTables.join(', ')} CASCADE;`;
const result = spawnSync(
  '/opt/homebrew/opt/libpq/bin/psql',
  [
    '--no-password',
    '--single-transaction',
    '--variable',
    'ON_ERROR_STOP=1',
    '--command',
    resetSql,
    '--file',
    dataFile,
  ],
  {
    encoding: 'utf8',
    env: {
      ...process.env,
      PGHOST: `db.${projectRef}.supabase.co`,
      PGPORT: '5432',
      PGUSER: 'postgres',
      PGPASSWORD: passwordResult.stdout.trim(),
      PGDATABASE: 'postgres',
      PGSSLMODE: 'require',
      PGCONNECT_TIMEOUT: '15',
    },
    maxBuffer: 100 * 1024 * 1024,
  },
);

if (result.status !== 0) {
  throw new Error(
    `Final data restore failed and was rolled back: ${(result.stderr || result.stdout).trim()}`,
  );
}

console.log(
  `Final Auth/public/Storage metadata restore completed atomically across ${uniqueTables.length} tables.`,
);
