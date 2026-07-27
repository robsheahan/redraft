import assert from 'node:assert/strict';
import healthHandler from '../api/health.js';

const previousUrl = process.env.SUPABASE_URL;
const previousServiceKey = process.env.SUPABASE_SERVICE_KEY;
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_KEY;

let statusCode = 200;
let responseBody: unknown;
const headers = new Map<string, string>();

const request = {
  method: 'GET',
  url: '/health',
  headers: {},
};

const response = {
  headersSent: false,
  setHeader(name: string, value: string) {
    headers.set(name.toLowerCase(), value);
    return this;
  },
  status(code: number) {
    statusCode = code;
    return this;
  },
  json(value: unknown) {
    responseBody = value;
    this.headersSent = true;
    return this;
  },
  end() {
    this.headersSent = true;
    return this;
  },
};

try {
  await healthHandler(request as any, response as any);
} finally {
  if (previousUrl === undefined) delete process.env.SUPABASE_URL;
  else process.env.SUPABASE_URL = previousUrl;
  if (previousServiceKey === undefined) delete process.env.SUPABASE_SERVICE_KEY;
  else process.env.SUPABASE_SERVICE_KEY = previousServiceKey;
}

assert.equal(statusCode, 200);
assert.deepEqual(responseBody, {
  ok: true,
  sha: process.env.VERCEL_GIT_COMMIT_SHA ?? null,
  env: process.env.VERCEL_ENV ?? null,
});
assert.equal(headers.get('access-control-allow-origin'), 'https://proofready.app');

console.log('Dependency-free health liveness check passed.');
