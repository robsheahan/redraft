#!/usr/bin/env node

/**
 * Upload Storage object bytes into a restored Supabase project and verify every
 * object against the source manifest.
 *
 * Usage:
 *   node scripts/restore-supabase-storage-backup.mjs \
 *     <project-ref> <keychain-api-service> <absolute-backup-directory>
 */

import {
  readFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { isAbsolute, relative, resolve } from 'node:path';
import { createClient } from '@supabase/supabase-js';

const [projectRef, keychainService, backupDir] = process.argv.slice(2);
if (!projectRef || !keychainService || !backupDir || !isAbsolute(backupDir)) {
  throw new Error('Expected project ref, Keychain API service and absolute backup directory.');
}

const keyResult = spawnSync('security', [
  'find-generic-password',
  '-a',
  'legacy:service_role',
  '-s',
  keychainService,
  '-w',
], { encoding: 'utf8' });
if (keyResult.status !== 0) {
  throw new Error(`Could not read service key from Keychain: ${keyResult.stderr.trim()}`);
}

const manifest = JSON.parse(readFileSync(resolve(backupDir, 'storage-manifest.json'), 'utf8'));
const storageRoot = resolve(backupDir, 'storage');
const supabase = createClient(
  `https://${projectRef}.supabase.co`,
  keyResult.stdout.trim(),
  { auth: { persistSession: false, autoRefreshToken: false } },
);

const { data: targetBuckets, error: bucketError } = await supabase.storage.listBuckets();
if (bucketError) throw bucketError;
const targetById = new Map((targetBuckets || []).map((bucket) => [bucket.id, bucket]));

for (const bucket of manifest.buckets) {
  const targetBucket = targetById.get(bucket.id);
  if (!targetBucket) throw new Error(`Target bucket is missing: ${bucket.id}`);
  if (targetBucket.public !== bucket.public) {
    throw new Error(`Target bucket privacy differs for ${bucket.id}`);
  }

  const verified = [];
  for (const object of bucket.objects) {
    const source = resolve(storageRoot, bucket.id, object.path);
    const relativeSource = relative(resolve(storageRoot, bucket.id), source);
    if (relativeSource.startsWith('..') || isAbsolute(relativeSource)) {
      throw new Error(`Unsafe Storage path: ${bucket.id}/${object.path}`);
    }
    const bytes = readFileSync(source);
    const sourceHash = createHash('sha256').update(bytes).digest('hex');
    if (sourceHash !== object.sha256 || bytes.length !== object.size) {
      throw new Error(`Local backup integrity failed for ${bucket.id}/${object.path}`);
    }

    const { error: uploadError } = await supabase.storage.from(bucket.id).upload(
      object.path,
      bytes,
      {
        upsert: true,
        contentType: object.content_type || undefined,
        cacheControl: object.cache_control || undefined,
      },
    );
    if (uploadError) {
      throw new Error(`Upload failed for ${bucket.id}/${object.path}: ${uploadError.message}`);
    }

    const { data: downloaded, error: downloadError } = await supabase.storage
      .from(bucket.id)
      .download(object.path);
    if (downloadError) {
      throw new Error(`Verification download failed for ${bucket.id}/${object.path}: ${downloadError.message}`);
    }
    const targetBytes = Buffer.from(await downloaded.arrayBuffer());
    const targetHash = createHash('sha256').update(targetBytes).digest('hex');
    if (targetBytes.length !== object.size || targetHash !== object.sha256) {
      throw new Error(`Target integrity failed for ${bucket.id}/${object.path}`);
    }
    verified.push({ path: object.path, size: targetBytes.length, sha256: targetHash });
  }

  const aggregate = createHash('sha256')
    .update(JSON.stringify(verified))
    .digest('hex');
  if (aggregate !== bucket.manifest_sha256) {
    throw new Error(`Target manifest hash differs for ${bucket.id}`);
  }
  console.log(`${bucket.id}: ${verified.length} objects verified, manifest ${aggregate}`);
}
