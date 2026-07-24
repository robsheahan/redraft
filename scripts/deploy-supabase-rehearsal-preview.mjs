#!/usr/bin/env node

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
import { parseEnv } from 'node:util';

const SOURCE_PROJECT_REF = 'jcxcbqsxshlwwvxlyyfd';
const TARGET_PROJECT_REF = 'ucshuzmgrsiktjzhhrdv';
const TARGET_KEYCHAIN_SERVICE = 'proofready-supabase-sydney-rehearsal-api';
const DEFAULT_PRODUCTION_ENV =
  '/private/tmp/proofready-supabase-migration-20260724/vercel-production.env';
const LOCAL_ENV_FALLBACK = '/Users/rob/proofready/.env.local';
const DEFAULT_SITE_URL = 'https://proofready-sydney-rehearsal.vercel.app';

const COPIED_PRODUCTION_ENV = [
  'ADMIN_USER_IDS',
  'AI_FALLBACK_PROVIDER',
  'AI_FAST_PROVIDER',
  'AI_PRIMARY_PROVIDER',
  'ANTHROPIC_API_KEY',
  'LTI_KEY_ID',
  'LTI_PRIVATE_KEY_HEX',
  'OPENAI_API_KEY',
  'OPENAI_FAST_MODEL',
  'OPENAI_PRIMARY_MODEL',
  'RESEND_API_KEY',
  'SENTRY_DSN',
];

function parseArgs(argv) {
  const args = {
    envFile: DEFAULT_PRODUCTION_ENV,
    siteUrl: DEFAULT_SITE_URL,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--env-file') {
      args.envFile = argv[index + 1] ?? '';
      index += 1;
    } else if (arg === '--site-url') {
      args.siteUrl = argv[index + 1] ?? '';
      index += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  const siteUrl = new URL(args.siteUrl);
  if (siteUrl.protocol !== 'https:' || siteUrl.pathname !== '/') {
    throw new Error('--site-url must be an HTTPS origin without a path.');
  }

  return args;
}

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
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
      '/Users/rob/Library/Keychains/login.keychain-db',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  ).stdout.trim();
}

function walkFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory)) {
    const fullPath = join(directory, entry);
    const stats = statSync(fullPath);
    if (stats.isDirectory()) {
      files.push(...walkFiles(fullPath));
    } else if (stats.isFile()) {
      files.push(fullPath);
    }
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
    throw new Error('The staged browser client was not fully switched to Sydney.');
  }
}

const args = parseArgs(process.argv.slice(2));
const productionEnv = parseEnv(readFileSync(args.envFile, 'utf8'));
const localEnv = parseEnv(readFileSync(LOCAL_ENV_FALLBACK, 'utf8'));
const anonKey = readKeychain('legacy:anon');
const serviceKey = readKeychain('legacy:service_role');

if (!anonKey || !serviceKey) {
  throw new Error('The rehearsal Supabase keys are missing from Keychain.');
}

const workspace = mkdtempSync('/private/tmp/proofready-sydney-preview-');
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
  'supabase/.temp',
  '/Users/rob/proofready/',
  `${workspace}/`,
]);

rewritePublicClient(workspace, anonKey);

const runtimeEnv = {};
for (const name of COPIED_PRODUCTION_ENV) {
  const value = productionEnv[name] || localEnv[name];
  if (value) runtimeEnv[name] = value;
}

Object.assign(runtimeEnv, {
  SITE_ORIGIN: args.siteUrl,
  SUPABASE_ANON_KEY: anonKey,
  SUPABASE_SERVICE_KEY: serviceKey,
  SUPABASE_SITE_URL: args.siteUrl,
  SUPABASE_URL: `https://${TARGET_PROJECT_REF}.supabase.co`,
});

const deployArgs = [
  'deploy',
  workspace,
  '--yes',
  '--force',
  '--skip-domain',
  '--target',
  'preview',
];

for (const [name, value] of Object.entries(runtimeEnv)) {
  deployArgs.push('--env', `${name}=${value}`);
}

const deployed = run('vercel', deployArgs);
const combinedOutput = `${deployed.stdout}\n${deployed.stderr}`;
const urls =
  combinedOutput.match(/https:\/\/[a-zA-Z0-9.-]+\.vercel\.app/g) ?? [];
const deploymentUrl = urls.at(-1) ?? null;

process.stdout.write(
  `${JSON.stringify(
    {
      deployment_url: deploymentUrl,
      site_origin: args.siteUrl,
      staged_workspace: workspace,
      target_project_ref: TARGET_PROJECT_REF,
      copied_integration_variables: COPIED_PRODUCTION_ENV.filter(
        (name) => runtimeEnv[name],
      ),
    },
    null,
    2,
  )}\n`,
);
