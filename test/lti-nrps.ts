import assert from 'node:assert/strict';
import { syncRoster, type SyncRosterDependencies } from '../lib/lti/nrps.js';
import { LtiAccountLinkRequiredError } from '../lib/lti/user-provision.js';
import type { LtiPlatform } from '../lib/lti/config.js';

const learnerRole = 'http://purl.imsglobal.org/vocab/lis/v2/membership#Learner';
const instructorRole = 'http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor';

const platform: LtiPlatform = {
  id: 'platform-1',
  school_name: 'Test School',
  issuer: 'https://canvas.test',
  client_id: 'client-1',
  deployment_id: 'deployment-1',
  hostname: 'canvas.test',
  jwks_url: 'https://canvas.test/jwks',
  auth_login_url: 'https://canvas.test/login',
  auth_token_url: 'https://canvas.test/token',
};

type Member = {
  status: 'Active' | 'Inactive';
  name?: string;
  given_name?: string;
  family_name?: string;
  email?: string;
  user_id: string;
  roles: string[];
};

function rosterResponse(members: Member[], next?: string): Response {
  return new Response(JSON.stringify({ members }), {
    status: 200,
    headers: next ? { Link: `<${next}>; rel="next"` } : undefined,
  });
}

function makeDependencies(
  overrides: Partial<SyncRosterDependencies> = {},
): { dependencies: SyncRosterDependencies; captures: Array<{ error: unknown; context?: Record<string, any> }> } {
  const captures: Array<{ error: unknown; context?: Record<string, any> }> = [];
  const fail = (name: string) => async () => {
    throw new Error(`unexpected ${name} call`);
  };
  const dependencies: SyncRosterDependencies = {
    getServiceAccessToken: async () => 'token-1',
    fetch: fail('fetch') as unknown as typeof fetch,
    provisionUser: fail('provisionUser') as unknown as SyncRosterDependencies['provisionUser'],
    enrolStudent: fail('enrolStudent') as unknown as SyncRosterDependencies['enrolStudent'],
    captureError(error, context) {
      captures.push({ error, context });
    },
    log() {},
    warn() {},
    ...overrides,
  };
  return { dependencies, captures };
}

const opts = {
  platform,
  classId: 'class-1',
  membershipsUrl: 'https://canvas.test/members?page=1',
};

{
  const fetches: Array<{ url: string; init?: RequestInit }> = [];
  const provisions: unknown[] = [];
  const enrolments: unknown[] = [];
  const { dependencies, captures } = makeDependencies({
    async fetch(input, init) {
      fetches.push({ url: String(input), init });
      return rosterResponse([{
        status: 'Active',
        given_name: 'Ada',
        family_name: 'Lovelace',
        email: ' Ada@Example.Test ',
        user_id: 'canvas-1',
        roles: [learnerRole],
      }]);
    },
    async provisionUser(input) {
      provisions.push(input);
      return { userId: 'proof-1', email: input.email, isNew: true };
    },
    async enrolStudent(classId, studentId) {
      enrolments.push([classId, studentId]);
    },
  });

  const result = await syncRoster(opts, dependencies);
  assert.deepEqual(result, {
    enrolled: 1,
    skippedNoEmail: 0,
    skippedLinkRequired: 0,
    skippedErrors: 0,
  });
  assert.equal(fetches.length, 1);
  assert.equal(fetches[0].url, opts.membershipsUrl);
  const headers = new Headers(fetches[0].init?.headers);
  assert.equal(headers.get('Authorization'), 'Bearer token-1');
  assert.equal(headers.get('Accept'), 'application/vnd.ims.lti-nrps.v2.membershipcontainer+json');
  assert.deepEqual(provisions, [{
    platformId: 'platform-1',
    canvasUserId: 'canvas-1',
    email: 'ada@example.test',
    displayName: 'Ada Lovelace',
    role: 'student',
  }]);
  assert.deepEqual(enrolments, [['class-1', 'proof-1']]);
  assert.deepEqual(captures, []);
}

{
  const warnings: unknown[][] = [];
  const enrolments: unknown[] = [];
  const { dependencies, captures } = makeDependencies({
    async fetch() {
      return rosterResponse([
        {
          status: 'Active',
          name: 'Existing Student',
          email: 'existing@example.test',
          user_id: 'canvas-existing',
          roles: [learnerRole],
        },
        {
          status: 'Active',
          name: 'Later Student',
          email: 'later@example.test',
          user_id: 'canvas-later',
          roles: [learnerRole],
        },
      ]);
    },
    async provisionUser(input) {
      if (input.canvasUserId === 'canvas-existing') {
        throw new LtiAccountLinkRequiredError('existing@example.test');
      }
      return { userId: 'proof-later', email: input.email, isNew: true };
    },
    async enrolStudent(classId, studentId) {
      enrolments.push([classId, studentId]);
    },
    warn(...args) {
      warnings.push(args);
    },
  });

  const result = await syncRoster(opts, dependencies);
  assert.deepEqual(result, {
    enrolled: 1,
    skippedNoEmail: 0,
    skippedLinkRequired: 1,
    skippedErrors: 0,
  });
  assert.deepEqual(enrolments, [['class-1', 'proof-later']]);
  assert.deepEqual(captures, []);
  assert.equal(warnings.length, 1);
  assert.match(String(warnings[0][0]), /pending account link/);
  assert.deepEqual(warnings[0][1], {
    platform: 'platform-1',
    canvas_user_id: 'canvas-existing',
    class_id: 'class-1',
  });
  assert.equal(JSON.stringify(warnings).includes('existing@example.test'), false);
}

{
  const writeFailure = new Error('synthetic membership write failure');
  const enrolments: string[] = [];
  const { dependencies, captures } = makeDependencies({
    async fetch() {
      return rosterResponse([
        {
          status: 'Active',
          email: 'student@example.test',
          user_id: 'canvas-write-failure',
          roles: [learnerRole],
        },
        {
          status: 'Active',
          email: 'later@example.test',
          user_id: 'canvas-after-failure',
          roles: [learnerRole],
        },
      ]);
    },
    async provisionUser(input) {
      return { userId: `proof-${input.canvasUserId}`, email: input.email, isNew: false };
    },
    async enrolStudent(_classId, studentId) {
      enrolments.push(studentId);
      if (studentId === 'proof-canvas-write-failure') throw writeFailure;
    },
  });

  const result = await syncRoster(opts, dependencies);
  assert.deepEqual(result, {
    enrolled: 1,
    skippedNoEmail: 0,
    skippedLinkRequired: 0,
    skippedErrors: 1,
  });
  assert.deepEqual(enrolments, ['proof-canvas-write-failure', 'proof-canvas-after-failure']);
  assert.equal(captures.length, 1);
  assert.equal(captures[0].error, writeFailure);
  assert.deepEqual(captures[0].context, {
    stage: 'roster-sync-member',
    platform: 'platform-1',
    canvas_user_id: 'canvas-write-failure',
    class_id: 'class-1',
  });
}

{
  const provisionedCanvasIds: string[] = [];
  const { dependencies, captures } = makeDependencies({
    async fetch() {
      return rosterResponse([
        {
          status: 'Inactive',
          email: 'inactive@example.test',
          user_id: 'inactive',
          roles: [learnerRole],
        },
        {
          status: 'Active',
          user_id: 'instructor-without-email',
          roles: [instructorRole],
        },
        {
          status: 'Active',
          user_id: 'learner-without-email',
          roles: [learnerRole],
        },
        {
          status: 'Active',
          email: 'valid@example.test',
          user_id: 'valid',
          roles: [learnerRole],
        },
      ]);
    },
    async provisionUser(input) {
      provisionedCanvasIds.push(input.canvasUserId);
      return { userId: `proof-${input.canvasUserId}`, email: input.email, isNew: false };
    },
    async enrolStudent() {},
  });

  const result = await syncRoster(opts, dependencies);
  assert.deepEqual(result, {
    enrolled: 1,
    skippedNoEmail: 1,
    skippedLinkRequired: 0,
    skippedErrors: 0,
  });
  assert.deepEqual(provisionedCanvasIds, ['valid']);
  assert.deepEqual(captures, []);
}

{
  const requestedUrls: string[] = [];
  const secondPageUrl = 'https://canvas.test/members?page=2';
  const { dependencies } = makeDependencies({
    async fetch(input) {
      requestedUrls.push(String(input));
      if (String(input) === opts.membershipsUrl) {
        return rosterResponse([{
          status: 'Active',
          email: 'first@example.test',
          user_id: 'first',
          roles: [learnerRole],
        }], secondPageUrl);
      }
      return rosterResponse([{
        status: 'Active',
        email: 'second@example.test',
        user_id: 'second',
        roles: [learnerRole],
      }]);
    },
    async provisionUser(input) {
      return { userId: `proof-${input.canvasUserId}`, email: input.email, isNew: false };
    },
    async enrolStudent() {},
  });

  const result = await syncRoster(opts, dependencies);
  assert.equal(result.enrolled, 2);
  assert.deepEqual(requestedUrls, [opts.membershipsUrl, secondPageUrl]);
}

{
  const { dependencies } = makeDependencies({
    async fetch() {
      return new Response('unavailable', { status: 503 });
    },
  });
  await assert.rejects(syncRoster(opts, dependencies), /NRPS fetch failed: 503 unavailable/);
}

console.log('LTI NRPS checks passed.');
