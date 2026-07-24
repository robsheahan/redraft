#!/usr/bin/env node

/**
 * Run a tracked SQL file against a Supabase project whose database password is
 * stored in macOS Keychain.
 *
 * Usage:
 *   node scripts/run-supabase-sql.mjs \
 *     <project-ref> <keychain-db-service> <absolute-sql-file>
 */

import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { isAbsolute } from 'node:path';

const [projectRef, keychainService, sqlFile] = process.argv.slice(2);
if (!projectRef || !keychainService || !sqlFile || !isAbsolute(sqlFile) || !existsSync(sqlFile)) {
  throw new Error('Expected project ref, Keychain database service and existing absolute SQL file.');
}

const passwordResult = spawnSync('security', [
  'find-generic-password',
  '-a',
  'postgres',
  '-s',
  keychainService,
  '-w',
], { encoding: 'utf8' });
if (passwordResult.status !== 0) {
  throw new Error(`Could not read database password from Keychain: ${passwordResult.stderr.trim()}`);
}

const result = spawnSync('/opt/homebrew/opt/libpq/bin/psql', [
  '--no-password',
  '--single-transaction',
  '--variable',
  'ON_ERROR_STOP=1',
  '--file',
  sqlFile,
], {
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
});
if (result.status !== 0) {
  throw new Error(`SQL transaction failed and was rolled back: ${(result.stderr || result.stdout).trim()}`);
}

console.log('SQL transaction completed.');
