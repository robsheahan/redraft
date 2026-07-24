#!/usr/bin/env node

/**
 * Restore a Supabase logical backup into a newly created project.
 *
 * The target database password is read from macOS Keychain and passed through
 * the child process environment. It is never printed or placed in argv.
 *
 * Usage:
 *   node scripts/restore-supabase-logical-backup.mjs \
 *     <project-ref> <keychain-db-service> <absolute-backup-directory>
 */

import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { isAbsolute, join } from 'node:path';

const [projectRef, keychainService, backupDir] = process.argv.slice(2);
if (!projectRef || !keychainService || !backupDir || !isAbsolute(backupDir)) {
  throw new Error('Expected project ref, Keychain database service and absolute backup directory.');
}

const files = ['roles.sql', 'schema.sql', 'data.sql'].map((name) => join(backupDir, name));
for (const file of files) {
  if (!existsSync(file)) throw new Error(`Missing backup file: ${file}`);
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
const password = passwordResult.stdout.trim();

const psql = '/opt/homebrew/opt/libpq/bin/psql';
const result = spawnSync(psql, [
  '--no-password',
  '--single-transaction',
  '--variable',
  'ON_ERROR_STOP=1',
  '--file',
  files[0],
  '--file',
  files[1],
  '--command',
  'SET session_replication_role = replica',
  '--file',
  files[2],
], {
  encoding: 'utf8',
  env: {
    ...process.env,
    PGHOST: `db.${projectRef}.supabase.co`,
    PGPORT: '5432',
    PGUSER: 'postgres',
    PGPASSWORD: password,
    PGDATABASE: 'postgres',
    PGSSLMODE: 'require',
    PGCONNECT_TIMEOUT: '15',
  },
  maxBuffer: 100 * 1024 * 1024,
});

if (result.status !== 0) {
  const detail = (result.stderr || result.stdout).trim();
  throw new Error(`Restore failed and was rolled back: ${detail}`);
}

console.log('Logical database/Auth restore completed in one transaction.');
