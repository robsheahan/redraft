#!/usr/bin/env node

/**
 * Persist Sydney Supabase production variables in Vercel, stage a browser
 * bundle containing the Sydney ref/anon key, and deploy it to production.
 * Existing production integration variables remain untouched.
 *
 * Usage:
 *   node scripts/deploy-supabase-production-cutover.mjs
 */

import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const SOURCE_PROJECT_REF = 'jcxcbqsxshlwwvxlyyfd';
const TARGET_PROJECT_REF = 'ucshuzmgrsiktjzhhrdv';
const TARGET_KEYCHAIN_SERVICE = 'proofready-supabase-sydney-rehearsal-api';
const SITE_URL = 'https://proofready.app';
const KEYCHAIN_PATH = '/Users/rob/Library/Keychains/login.keychain-db';

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 30 * 1024 * 1024,
    ...options,
  });
  if (result.status !== 0) {
    throw new Error(
      `${command} failed:\n${(result.stderr || result.stdout || '').trim()}`,
    );
  }
  return {
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function readKeychain(account) {
  return run(
    '/usr/bin/security',
    [
      'find-generic-password',
      '-s',
      TARGET_KEYCHAIN_SERVICE,
      '-a',
      account,
      '-w',
      KEYCHAIN_PATH,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  ).stdout.trim();
}

function walkFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory)) {
    const fullPath = join(directory, entry);
    const stats = statSync(fullPath);
    if (stats.isDirectory()) files.push(...walkFiles(fullPath));
    else if (stats.isFile()) files.push(fullPath);
  }
  return files;
}

function rewritePublicClient(workspace, anonKey) {
  const publicDirectory = join(workspace, 'public');
  const candidateFiles = walkFiles(publicDirectory).filter((file) =>
    /\.(html|js|css|json|txt)$/i.test(file),
  );

  for (const file of candidateFiles) {
    const original = readFileSync(file, 'utf8');
    let updated = original.replaceAll(SOURCE_PROJECT_REF, TARGET_PROJECT_REF);
    if (file.endsWith('/public/js/app.js')) {
      updated = updated.replace(
        /const SUPABASE_ANON_KEY = '[^']+';/,
        `const SUPABASE_ANON_KEY = '${anonKey}';`,
      );
    }
    if (updated !== original) {
      writeFileSync(file, updated, { encoding: 'utf8', mode: 0o644 });
    }
  }

  const appSource = readFileSync(join(publicDirectory, 'js/app.js'), 'utf8');
  if (
    !appSource.includes(`https://${TARGET_PROJECT_REF}.supabase.co`) ||
    !appSource.includes(anonKey) ||
    appSource.includes(SOURCE_PROJECT_REF)
  ) {
    throw new Error('The staged production browser client was not fully switched to Sydney.');
  }
}

function setProductionEnv(name, value) {
  const args = ['env', 'add', name, 'production', '--force', '--yes'];
  run('vercel', args, {
    cwd: '/Users/rob/proofready',
    input: value,
  });
}

const anonKey = readKeychain('legacy:anon');
const serviceKey = readKeychain('legacy:service_role');
if (!anonKey || !serviceKey) {
  throw new Error('Sydney Supabase API keys are missing from Keychain.');
}

setProductionEnv('SUPABASE_URL', `https://${TARGET_PROJECT_REF}.supabase.co`);
setProductionEnv('SUPABASE_SERVICE_KEY', serviceKey);
setProductionEnv('SUPABASE_ANON_KEY', anonKey);
setProductionEnv('SUPABASE_SITE_URL', SITE_URL);
setProductionEnv('SITE_ORIGIN', SITE_URL);

const workspace = mkdtempSync('/private/tmp/proofready-sydney-production-');
chmodSync(workspace, 0o700);
run('rsync', [
  '-a',
  '--exclude',
  '.git',
  '--exclude',
  'node_modules',
  '--exclude',
  '.env',
  '--exclude',
  '.env.*',
  '--exclude',
  'maintenance',
  '--exclude',
  'supabase/.temp',
  '/Users/rob/proofready/',
  `${workspace}/`,
]);
rewritePublicClient(workspace, anonKey);

const deployed = run(
  'vercel',
  ['deploy', '.', '--prod', '--yes', '--force', '--skip-domain'],
  { cwd: workspace },
);
const combinedOutput = `${deployed.stdout}\n${deployed.stderr}`;
const urls =
  combinedOutput.match(/https:\/\/[a-zA-Z0-9.-]+\.vercel\.app/g) ?? [];
const deploymentUrl =
  urls.find((url) =>
    /^https:\/\/redraft-[a-z0-9]{8,}-robs-projects-8c2fff67\.vercel\.app$/.test(
      url,
    ),
  ) ?? null;
if (!deploymentUrl) {
  throw new Error('Vercel did not report the production deployment URL.');
}

process.stdout.write(
  `${JSON.stringify(
    {
      deployment_url: deploymentUrl,
      site_origin: SITE_URL,
      staged_workspace: workspace,
      target_project_ref: TARGET_PROJECT_REF,
      persistent_environment_variables_updated: [
        'SITE_ORIGIN',
        'SUPABASE_ANON_KEY',
        'SUPABASE_SERVICE_KEY',
        'SUPABASE_SITE_URL',
        'SUPABASE_URL',
      ],
    },
    null,
    2,
  )}\n`,
);
