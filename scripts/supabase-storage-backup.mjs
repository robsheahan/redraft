#!/usr/bin/env node

/**
 * Download every object from every Supabase Storage bucket and create an
 * integrity manifest. Storage object bytes are not included in database dumps.
 *
 * Usage:
 *   node --env-file=.env.local scripts/supabase-storage-backup.mjs \
 *     /absolute/private/output/directory
 */

import {
  chmodSync,
  mkdirSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { isAbsolute, relative, resolve } from 'node:path';
import { createClient } from '@supabase/supabase-js';

const outputDir = process.argv[2];
if (!outputDir || !isAbsolute(outputDir)) {
  throw new Error('Pass an absolute output directory.');
}

const projectUrl = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_KEY;
if (!projectUrl || !serviceKey) {
  throw new Error('SUPABASE_URL and SUPABASE_SERVICE_KEY are required.');
}

const storageRoot = resolve(outputDir, 'storage');
mkdirSync(storageRoot, { recursive: true, mode: 0o700 });
chmodSync(storageRoot, 0o700);

const supabase = createClient(projectUrl, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function listObjects(bucket) {
  const objects = [];
  const prefixes = [''];
  while (prefixes.length > 0) {
    const prefix = prefixes.shift();
    for (let offset = 0; ; offset += 1_000) {
      const { data, error } = await supabase.storage.from(bucket).list(prefix, {
        limit: 1_000,
        offset,
        sortBy: { column: 'name', order: 'asc' },
      });
      if (error) throw new Error(`${bucket}/${prefix}: ${error.message}`);

      const rows = data || [];
      for (const row of rows) {
        const path = prefix ? `${prefix}/${row.name}` : row.name;
        if (row.metadata == null) prefixes.push(path);
        else objects.push({ path, metadata: row.metadata });
      }
      if (rows.length < 1_000) break;
    }
  }
  return objects.sort((a, b) => a.path.localeCompare(b.path));
}

const { data: buckets, error: bucketError } = await supabase.storage.listBuckets();
if (bucketError) throw bucketError;

const manifest = {
  captured_at: new Date().toISOString(),
  source_project_url: new URL(projectUrl).origin,
  buckets: [],
};

for (const bucket of buckets || []) {
  const bucketRoot = resolve(storageRoot, bucket.id);
  mkdirSync(bucketRoot, { recursive: true, mode: 0o700 });
  const entries = [];
  const objects = await listObjects(bucket.id);

  for (const object of objects) {
    const target = resolve(bucketRoot, object.path);
    const relativeTarget = relative(bucketRoot, target);
    if (relativeTarget.startsWith('..') || isAbsolute(relativeTarget)) {
      throw new Error(`Unsafe Storage path: ${bucket.id}/${object.path}`);
    }

    const { data, error } = await supabase.storage.from(bucket.id).download(object.path);
    if (error) throw new Error(`${bucket.id}/${object.path}: ${error.message}`);
    const bytes = Buffer.from(await data.arrayBuffer());

    mkdirSync(resolve(target, '..'), { recursive: true, mode: 0o700 });
    writeFileSync(target, bytes, { mode: 0o600 });
    chmodSync(target, 0o600);
    entries.push({
      path: object.path,
      size: bytes.length,
      content_type: object.metadata?.mimetype || null,
      cache_control: object.metadata?.cacheControl || null,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
  }

  const aggregate = createHash('sha256')
    .update(JSON.stringify(entries.map(({ path, size, sha256 }) => ({ path, size, sha256 }))))
    .digest('hex');

  manifest.buckets.push({
    id: bucket.id,
    public: bucket.public,
    file_size_limit: bucket.file_size_limit,
    allowed_mime_types: bucket.allowed_mime_types,
    objects: entries,
    total_bytes: entries.reduce((total, entry) => total + entry.size, 0),
    manifest_sha256: aggregate,
  });

  console.log(`${bucket.id}: ${entries.length} objects, ${manifest.buckets.at(-1).total_bytes} bytes`);
}

const manifestPath = resolve(outputDir, 'storage-manifest.json');
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
chmodSync(manifestPath, 0o600);
