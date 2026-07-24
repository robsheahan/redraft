#!/usr/bin/env node

/**
 * Create a Supabase project without exposing its database password.
 *
 * A random password is written directly to macOS Keychain, then passed to the
 * Supabase CLI in memory. Only non-secret project metadata is printed.
 *
 * Usage:
 *   node scripts/create-supabase-project.mjs \
 *     <project-name> <org-id> <region> <keychain-service>
 */

import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const [projectName, organizationId, region, keychainService] = process.argv.slice(2);
if (!projectName || !organizationId || !region || !keychainService) {
  throw new Error('Expected project name, organisation ID, region and Keychain service name.');
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    ...options,
  });
  if (result.status !== 0) {
    throw new Error(`${command} failed: ${(result.stderr || result.stdout).trim()}`);
  }
  return result.stdout;
}

const existing = JSON.parse(run('supabase', ['projects', 'list', '--output', 'json']));
if (existing.some((project) => project.name === projectName)) {
  throw new Error(`A Supabase project named ${projectName} already exists.`);
}

const password = randomBytes(32).toString('base64url');
run('security', [
  'add-generic-password',
  '-a',
  'postgres',
  '-s',
  keychainService,
  '-w',
  password,
  '-U',
]);

const createdRaw = run('supabase', [
  'projects',
  'create',
  projectName,
  '--org-id',
  organizationId,
  '--db-password',
  password,
  '--region',
  region,
  '--output',
  'json',
]);

const created = JSON.parse(createdRaw);
console.log(JSON.stringify({
  id: created.id || created.ref,
  name: created.name,
  region: created.region,
  status: created.status,
  database_host: created.database?.host || null,
  keychain_service: keychainService,
}, null, 2));
