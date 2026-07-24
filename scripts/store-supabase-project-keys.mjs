#!/usr/bin/env node

/**
 * Fetch Supabase project API keys into macOS Keychain without printing or
 * persisting their values.
 *
 * Usage:
 *   node scripts/store-supabase-project-keys.mjs \
 *     <project-ref> <keychain-service>
 */

import { spawnSync } from 'node:child_process';

const [projectRef, keychainService] = process.argv.slice(2);
if (!projectRef || !keychainService) {
  throw new Error('Expected a project ref and Keychain service name.');
}

function run(command, args) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`${command} failed: ${(result.stderr || result.stdout).trim()}`);
  }
  return result.stdout;
}

const keys = JSON.parse(run('supabase', [
  'projects',
  'api-keys',
  '--project-ref',
  projectRef,
  '--output',
  'json',
]));

for (const key of keys) {
  const account = `${key.type}:${key.name}`;
  run('security', [
    'add-generic-password',
    '-a',
    account,
    '-s',
    keychainService,
    '-w',
    key.api_key,
    '-U',
  ]);
  console.log(`stored ${account}`);
}
