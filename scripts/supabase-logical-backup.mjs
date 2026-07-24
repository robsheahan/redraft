#!/usr/bin/env node

/**
 * Create the three logical backup files recommended by Supabase without
 * requiring Docker Desktop.
 *
 * The Supabase CLI's --dry-run output contains a short-lived login role and the
 * exact pg_dump/sed pipeline it would otherwise execute in Docker. This helper
 * captures that script in memory, runs it with Homebrew libpq, and writes only
 * the resulting SQL. The temporary password is never printed or persisted.
 *
 * Prerequisites:
 *   - `supabase login`
 *   - the repository linked to the intended source project
 *   - Homebrew `libpq`
 *
 * Usage:
 *   node scripts/supabase-logical-backup.mjs /absolute/private/output/directory
 */

import {
  chmodSync,
  mkdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { isAbsolute, join } from 'node:path';

const outputDir = process.argv[2];
if (!outputDir || !isAbsolute(outputDir)) {
  throw new Error('Pass an absolute output directory.');
}

mkdirSync(outputDir, { recursive: true, mode: 0o700 });
chmodSync(outputDir, 0o700);

const jobs = [
  { file: 'roles.sql', args: ['--role-only'] },
  { file: 'schema.sql', args: [] },
  {
    file: 'data.sql',
    args: [
      '--use-copy',
      '--data-only',
      '-x',
      'storage.buckets_vectors',
      '-x',
      'storage.vector_indexes',
    ],
  },
];

const commandPath = [
  '/opt/homebrew/opt/libpq/bin',
  '/opt/homebrew/bin',
  '/usr/bin',
  '/bin',
].join(':');

for (const job of jobs) {
  const dryRun = spawnSync(
    'supabase',
    ['db', 'dump', '--linked', '--dry-run', ...job.args],
    {
      encoding: 'utf8',
      env: { ...process.env, PATH: commandPath },
      maxBuffer: 20 * 1024 * 1024,
    },
  );
  if (dryRun.status !== 0) {
    throw new Error(`Supabase could not prepare ${job.file}: ${dryRun.stderr.trim()}`);
  }

  const scriptStart = dryRun.stdout.indexOf('#!/usr/bin/env bash');
  if (scriptStart < 0) {
    throw new Error(`Supabase returned no executable dump script for ${job.file}.`);
  }
  const script = dryRun.stdout.slice(scriptStart);

  const dump = spawnSync('/bin/bash', [], {
    input: script,
    env: { ...process.env, PATH: commandPath },
    maxBuffer: 1024 * 1024 * 1024,
  });
  if (dump.status !== 0) {
    const detail = Buffer.from(dump.stderr || '').toString('utf8').trim();
    throw new Error(`Database dump failed for ${job.file}: ${detail}`);
  }

  const target = join(outputDir, job.file);
  writeFileSync(target, dump.stdout, { mode: 0o600 });
  chmodSync(target, 0o600);
  const bytes = statSync(target).size;
  if (bytes === 0) throw new Error(`${job.file} was empty.`);
  console.log(`${job.file}: ${bytes} bytes`);
}
