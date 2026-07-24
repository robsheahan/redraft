#!/usr/bin/env node

/**
 * Deploy the full application build with every route rewritten to a no-store
 * 503 maintenance handler. Staging the full tree satisfies the Vercel
 * project's configured Serverless Function patterns.
 *
 * Usage:
 *   node scripts/deploy-production-maintenance.mjs --preview
 *   node scripts/deploy-production-maintenance.mjs --production
 */

import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const mode = process.argv[2];
if (!['--preview', '--production'].includes(mode)) {
  throw new Error('Pass exactly --preview or --production.');
}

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

const workspace = mkdtempSync('/private/tmp/proofready-maintenance-');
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

// Rewrites run after the filesystem by default. Remove staged static assets so
// stale browser pages cannot bypass the maintenance handler.
rmSync(join(workspace, 'public'), { force: true, recursive: true });
mkdirSync(join(workspace, 'public'), { mode: 0o700 });
copyFileSync(
  '/Users/rob/proofready/maintenance/api/maintenance.js',
  join(workspace, 'api/maintenance.js'),
);
const config = JSON.parse(
  readFileSync('/Users/rob/proofready/vercel.json', 'utf8'),
);
config.rewrites = [
  { source: '/(.*)', destination: '/api/maintenance' },
];
writeFileSync(
  join(workspace, 'vercel.json'),
  `${JSON.stringify(config, null, 2)}\n`,
  { mode: 0o600 },
);

const deployArgs = ['deploy', '.', '--yes', '--force'];
if (mode === '--production') deployArgs.push('--prod');
else deployArgs.push('--target', 'preview', '--skip-domain');

const deployed = run('vercel', deployArgs, {
  cwd: workspace,
});
const combinedOutput = `${deployed.stdout}\n${deployed.stderr}`;
const urls =
  combinedOutput.match(/https:\/\/[a-zA-Z0-9.-]+\.vercel\.app/g) ?? [];
const deploymentUrl = urls.at(-1) ?? null;
if (!deploymentUrl) {
  throw new Error('Vercel did not report the maintenance deployment URL.');
}

process.stdout.write(
  `${JSON.stringify(
    {
      deployment_url: deploymentUrl,
      mode: mode === '--production' ? 'production' : 'preview',
      staged_workspace: workspace,
    },
    null,
    2,
  )}\n`,
);
