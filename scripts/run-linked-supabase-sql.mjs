#!/usr/bin/env node

/**
 * Run a tracked SQL file against the Supabase project currently linked by the
 * CLI. The CLI supplies a short-lived database role in memory; credentials are
 * never printed, persisted, or placed in argv.
 *
 * Usage:
 *   node scripts/run-linked-supabase-sql.mjs \
 *     <expected-project-ref> <absolute-sql-file>
 */

import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { parseEnv } from 'node:util';

const [expectedProjectRef, sqlFile] = process.argv.slice(2);
if (
  !/^[a-z]{20}$/.test(expectedProjectRef ?? '') ||
  !sqlFile ||
  !isAbsolute(sqlFile) ||
  !existsSync(sqlFile)
) {
  throw new Error('Expected a 20-letter project ref and an existing absolute SQL file.');
}

const linkedRefPath = '/Users/rob/proofready/supabase/.temp/project-ref';
const linkedRef = readFileSync(linkedRefPath, 'utf8').trim();
if (linkedRef !== expectedProjectRef) {
  throw new Error(
    `Refusing to run SQL: CLI is linked to ${linkedRef || '(unknown)'}, not ${expectedProjectRef}.`,
  );
}

const commandPath = [
  '/opt/homebrew/opt/libpq/bin',
  '/opt/homebrew/bin',
  '/usr/bin',
  '/bin',
].join(':');

const dryRun = spawnSync(
  'supabase',
  ['db', 'dump', '--linked', '--dry-run'],
  {
    encoding: 'utf8',
    env: { ...process.env, PATH: commandPath },
    maxBuffer: 20 * 1024 * 1024,
  },
);
if (dryRun.status !== 0) {
  throw new Error(`Supabase could not create a short-lived login: ${dryRun.stderr.trim()}`);
}

const scriptStart = dryRun.stdout.indexOf('#!/usr/bin/env bash');
if (scriptStart < 0) {
  throw new Error('Supabase returned no database command script.');
}

const assignments = dryRun.stdout
  .slice(scriptStart)
  .split('\n')
  .filter((line) =>
    /^(?:export )?PG(?:HOST|PORT|USER|PASSWORD|DATABASE)=/.test(line.trim()),
  )
  .map((line) => line.trim().replace(/^export /, ''))
  .join('\n');
const connection = parseEnv(assignments);
for (const name of ['PGHOST', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATABASE']) {
  if (!connection[name]) {
    throw new Error(`Supabase did not provide ${name}.`);
  }
}

const result = spawnSync(
  '/opt/homebrew/opt/libpq/bin/psql',
  [
    '--no-password',
    '--single-transaction',
    '--variable',
    'ON_ERROR_STOP=1',
    '--file',
    sqlFile,
  ],
  {
    encoding: 'utf8',
    env: {
      ...process.env,
      ...connection,
      PATH: commandPath,
      PGSSLMODE: 'require',
      PGCONNECT_TIMEOUT: '15',
    },
    maxBuffer: 100 * 1024 * 1024,
  },
);

if (result.status !== 0) {
  throw new Error(
    `Linked SQL transaction failed and was rolled back: ${(result.stderr || result.stdout).trim()}`,
  );
}

console.log(`SQL transaction completed on linked project ${expectedProjectRef}.`);
