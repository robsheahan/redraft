#!/usr/bin/env node

/**
 * Mechanically persist the already-verified Sydney browser configuration in
 * the local source tree after production cutover succeeds.
 */

import {
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const SOURCE_PROJECT_REF = 'jcxcbqsxshlwwvxlyyfd';
const TARGET_PROJECT_REF = 'ucshuzmgrsiktjzhhrdv';
const PUBLIC_DIRECTORY = '/Users/rob/proofready/public';
const KEYCHAIN_PATH = '/Users/rob/Library/Keychains/login.keychain-db';
const KEYCHAIN_SERVICE = 'proofready-supabase-sydney-rehearsal-api';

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

const anonKey = execFileSync(
  '/usr/bin/security',
  [
    'find-generic-password',
    '-s',
    KEYCHAIN_SERVICE,
    '-a',
    'legacy:anon',
    '-w',
    KEYCHAIN_PATH,
  ],
  {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  },
).trim();
if (!anonKey) throw new Error('Sydney anon key is missing from Keychain.');

let changedFiles = 0;
for (const file of walkFiles(PUBLIC_DIRECTORY).filter((candidate) =>
  /\.(html|js|css|json|txt)$/i.test(candidate),
)) {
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
    changedFiles += 1;
  }
}

const appSource = readFileSync(join(PUBLIC_DIRECTORY, 'js/app.js'), 'utf8');
if (
  !appSource.includes(`https://${TARGET_PROJECT_REF}.supabase.co`) ||
  !appSource.includes(anonKey) ||
  appSource.includes(SOURCE_PROJECT_REF)
) {
  throw new Error('The local browser client was not fully switched to Sydney.');
}

console.log(`Persisted Sydney browser configuration in ${changedFiles} public files.`);
