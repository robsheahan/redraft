#!/usr/bin/env node

/**
 * Rehearsal-only browser login smoke test.
 *
 * Uses a temporary Sydney Auth user and a temporary headless Chrome profile.
 * The Vercel and Supabase credentials stay in memory. The user, browser
 * profile and any associated session are removed at the end.
 */

import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';

const PROJECT_REF = 'ucshuzmgrsiktjzhhrdv';
const PROJECT_URL = `https://${PROJECT_REF}.supabase.co`;
const DEPLOYMENT_URL =
  process.env.PROOFREADY_BROWSER_SITE_URL ||
  'https://redraft-i0gbzdrv6-robs-projects-8c2fff67.vercel.app';
const SUPABASE_KEYCHAIN_SERVICE =
  'proofready-supabase-sydney-rehearsal-api';
const KEYCHAIN_PATH = '/Users/rob/Library/Keychains/login.keychain-db';
const VERCEL_AUTH_PATH =
  '/Users/rob/Library/Application Support/com.vercel.cli/auth.json';
const VERCEL_PROJECT_PATH = '/Users/rob/proofready/.vercel/project.json';
const CHROME_PATH =
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const sleep = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

function readKeychain(account) {
  return execFileSync(
    '/usr/bin/security',
    [
      'find-generic-password',
      '-s',
      SUPABASE_KEYCHAIN_SERVICE,
      '-a',
      account,
      '-w',
      KEYCHAIN_PATH,
    ],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  ).trim();
}

async function supabaseRequest(url, key, init = {}) {
  const response = await fetch(url, {
    ...init,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
  });
  const text = await response.text();
  let body = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = {};
  }
  if (!response.ok) {
    throw new Error(`Supabase request failed with HTTP ${response.status}.`);
  }
  return body;
}

async function getVercelBypassToken() {
  const auth = JSON.parse(readFileSync(VERCEL_AUTH_PATH, 'utf8'));
  const link = JSON.parse(readFileSync(VERCEL_PROJECT_PATH, 'utf8'));
  const response = await fetch(
    `https://api.vercel.com/v9/projects/${encodeURIComponent(link.projectId)}?teamId=${encodeURIComponent(link.orgId)}`,
    {
      headers: {
        Authorization: `Bearer ${auth.token}`,
      },
    },
  );
  if (!response.ok) {
    throw new Error(`Vercel project lookup failed with HTTP ${response.status}.`);
  }
  const project = await response.json();
  const tokens = project.protectionBypass || {};
  const token = Object.keys(tokens).find(
    (candidate) => tokens[candidate]?.scope === 'automation-bypass',
  );
  if (!token) {
    throw new Error('No Vercel automation-bypass token is configured.');
  }
  return token;
}

async function waitForFile(path, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) return;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${path}.`);
}

class CdpClient {
  constructor(webSocketUrl) {
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.socket = new WebSocket(webSocketUrl);
  }

  async open() {
    if (this.socket.readyState === WebSocket.OPEN) return;
    await new Promise((resolve, reject) => {
      this.socket.addEventListener('open', resolve, { once: true });
      this.socket.addEventListener('error', reject, { once: true });
    });
    this.socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result);
        return;
      }
      for (const listener of this.listeners.get(message.method) || []) {
        listener(message.params);
      }
    });
  }

  on(method, listener) {
    const listeners = this.listeners.get(method) || [];
    listeners.push(listener);
    this.listeners.set(method, listeners);
  }

  send(method, params = {}) {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { reject, resolve });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    this.socket.close();
  }
}

async function evaluate(client, expression) {
  const result = await client.send('Runtime.evaluate', {
    awaitPromise: true,
    expression,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error('The browser evaluation failed.');
  }
  return result.result?.value;
}

async function waitForEvaluation(
  client,
  expression,
  predicate,
  timeoutMs = 30_000,
) {
  const deadline = Date.now() + timeoutMs;
  let lastValue;
  while (Date.now() < deadline) {
    try {
      lastValue = await evaluate(client, expression);
      if (predicate(lastValue)) return lastValue;
    } catch {
      // Navigation can briefly destroy the execution context.
    }
    await sleep(250);
  }
  throw new Error(
    `Browser condition timed out (last value: ${JSON.stringify(lastValue)}).`,
  );
}

const anonKey = readKeychain('legacy:anon');
const serviceKey = readKeychain('legacy:service_role');
const protectedDeployment =
  new URL(DEPLOYMENT_URL).hostname.endsWith('.vercel.app');
const bypassToken = protectedDeployment
  ? await getVercelBypassToken()
  : '';
const suffix = randomBytes(10).toString('hex');
const email = `codex-rehearsal-browser-${suffix}@example.invalid`;
const password = randomBytes(24).toString('base64url');
const chromeProfile = mkdtempSync('/private/tmp/proofready-browser-smoke-');
chmodSync(chromeProfile, 0o700);

let userId = '';
let chromeProcess;
let client;
let userDeleted = false;

try {
  const created = await supabaseRequest(
    `${PROJECT_URL}/auth/v1/admin/users`,
    serviceKey,
    {
      method: 'POST',
      body: JSON.stringify({
        app_metadata: { role: 'student' },
        email,
        email_confirm: true,
        password,
        user_metadata: {
          disclosure_acknowledged: new Date().toISOString(),
          display_name: 'Browser smoke test',
        },
      }),
    },
  );
  userId = created.id;

  const { spawn } = await import('node:child_process');
  chromeProcess = spawn(
    CHROME_PATH,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${chromeProfile}`,
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-default-apps',
      '--disable-gpu',
      '--disable-sync',
      '--hide-scrollbars',
      '--no-default-browser-check',
      '--no-first-run',
      'about:blank',
    ],
    {
      stdio: 'ignore',
    },
  );

  const portFile = `${chromeProfile}/DevToolsActivePort`;
  await waitForFile(portFile);
  const [port] = readFileSync(portFile, 'utf8').trim().split('\n');
  const targetsResponse = await fetch(`http://127.0.0.1:${port}/json/list`);
  const targets = await targetsResponse.json();
  const page = targets.find((target) => target.type === 'page');
  if (!page?.webSocketDebuggerUrl) {
    throw new Error('Chrome did not expose a debuggable page.');
  }

  client = new CdpClient(page.webSocketDebuggerUrl);
  await client.open();
  await Promise.all([
    client.send('Page.enable'),
    client.send('Runtime.enable'),
    client.send('Network.enable'),
  ]);

  const responses = [];
  client.on('Network.responseReceived', ({ response }) => {
    let parsed;
    try {
      parsed = new URL(response.url);
    } catch {
      return;
    }
    if (
      parsed.hostname.endsWith('.vercel.app') ||
      parsed.hostname.endsWith('.proofready.app') ||
      parsed.hostname === 'proofready.app' ||
      parsed.hostname === `${PROJECT_REF}.supabase.co`
    ) {
      responses.push({
        host: parsed.hostname,
        path: parsed.pathname,
        status: response.status,
      });
    }
  });

  const bypassUrl = protectedDeployment
    ? `${DEPLOYMENT_URL}/?x-vercel-protection-bypass=` +
      `${encodeURIComponent(bypassToken)}&x-vercel-set-bypass-cookie=true`
    : `${DEPLOYMENT_URL}/`;
  await client.send('Page.navigate', { url: bypassUrl });
  await waitForEvaluation(
    client,
    'document.readyState',
    (value) => value === 'complete',
  );

  await client.send('Page.navigate', { url: `${DEPLOYMENT_URL}/auth.html` });
  await waitForEvaluation(
    client,
    `({
      ready: document.readyState,
      hasLogin: typeof login === 'function',
      hasEmail: Boolean(document.getElementById('loginEmail'))
    })`,
    (value) =>
      value?.ready === 'complete' && value.hasLogin && value.hasEmail,
  );

  await evaluate(
    client,
    `(() => {
      document.getElementById('loginEmail').value = ${JSON.stringify(email)};
      document.getElementById('loginPassword').value = ${JSON.stringify(password)};
      login();
      return true;
    })()`,
  );

  const dashboard = await waitForEvaluation(
    client,
    `({
      path: location.pathname,
      navUser: document.getElementById('navUser')?.textContent || '',
      error: document.getElementById('error')?.textContent || ''
    })`,
    (value) =>
      value?.path === '/student.html' && value.navUser === email,
    45_000,
  );

  await sleep(2_000);
  const sameOriginApi = responses.filter(
    (response) =>
      (response.host.endsWith('.vercel.app') ||
        response.host === 'api.proofready.app') &&
      ['/api/class', '/api/me'].includes(response.path),
  );
  const failedApplicationResponses = responses.filter(
    (response) => response.status >= 400,
  );
  const apiStatus = (path) => {
    const statuses = sameOriginApi
      .filter((response) => response.path === path)
      .map((response) => response.status);
    return {
      observed: [...new Set(statuses)],
      successful: statuses.includes(200),
    };
  };

  process.stdout.write(
    `${JSON.stringify(
      {
        browser_dashboard_path: dashboard.path,
        browser_password_login_succeeded: dashboard.navUser === email,
        class_api: apiStatus('/api/class'),
        me_api: apiStatus('/api/me'),
        failed_application_responses: failedApplicationResponses,
      },
      null,
      2,
    )}\n`,
  );
} finally {
  client?.close();
  chromeProcess?.kill('SIGTERM');
  await sleep(250);

  if (userId) {
    await supabaseRequest(
      `${PROJECT_URL}/auth/v1/admin/users/${encodeURIComponent(userId)}`,
      serviceKey,
      { method: 'DELETE' },
    );
    userDeleted = true;
  }

  rmSync(chromeProfile, { force: true, recursive: true });
  process.stdout.write(
    `${JSON.stringify({
      temporary_browser_profile_deleted: !existsSync(chromeProfile),
      temporary_user_deleted: userDeleted,
    })}\n`,
  );
}
