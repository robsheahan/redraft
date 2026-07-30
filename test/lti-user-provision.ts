import assert from 'node:assert/strict';
import {
  generateLoginUrlForUser,
  LtiAccountLinkRequiredError,
  provisionUser,
} from '../lib/lti/user-provision.js';

const provisionInput = {
  platformId: 'platform-1',
  canvasUserId: 'canvas-1',
  email: 'student@example.test',
  displayName: 'Test Student',
  role: 'student' as const,
};

function mappingQuery(
  result: () => Promise<{ data: unknown; error: unknown }>,
): Record<string, any> {
  const query: Record<string, any> = {
    select() { return query; },
    eq() { return query; },
    update() { return query; },
    maybeSingle: result,
  };
  return query;
}

{
  const lookupError = {
    code: '42501',
    message: 'synthetic mapping lookup failure',
    details: null,
    hint: null,
  };
  const getClient = () => ({
    from() {
      return mappingQuery(async () => ({ data: null, error: lookupError }));
    },
  });

  await assert.rejects(
    provisionUser(provisionInput, getClient as any),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error instanceof LtiAccountLinkRequiredError, false);
      assert.match(error.message, /mapping lookup failed.*synthetic mapping lookup failure/);
      assert.equal(error.cause, lookupError);
      return true;
    },
  );
}

{
  let mappingRead = 0;
  const retryError = {
    code: '08006',
    message: 'synthetic retry lookup failure',
    details: null,
    hint: null,
  };
  const getClient = () => ({
    from() {
      return mappingQuery(async () => {
        mappingRead++;
        if (mappingRead === 1) return { data: null, error: null };
        return { data: null, error: retryError };
      });
    },
    auth: {
      admin: {
        async createUser() {
          return {
            data: { user: null },
            error: {
              code: 'email_exists',
              message: 'A user with this email has already been registered',
            },
          };
        },
      },
    },
  });

  await assert.rejects(
    provisionUser(provisionInput, getClient as any),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error instanceof LtiAccountLinkRequiredError, false);
      assert.match(error.message, /mapping race lookup failed.*synthetic retry lookup failure/);
      assert.equal(error.cause, retryError);
      return true;
    },
  );
}

{
  const calls: unknown[] = [];
  const getClient = () => ({
    auth: {
      admin: {
        async getUserById(userId: string) {
          calls.push(['getUserById', userId]);
          return {
            data: { user: { id: userId, email: ' Canonical@Example.Test ' } },
            error: null,
          };
        },
        async generateLink(input: unknown) {
          calls.push(['generateLink', input]);
          return {
            data: {
              user: { id: 'proof-1' },
              properties: { action_link: 'https://auth.test/magic-link' },
            },
            error: null,
          };
        },
      },
    },
  });

  const url = await generateLoginUrlForUser(
    'proof-1',
    'https://proofready.test/class',
    getClient as any,
  );
  assert.equal(url, 'https://auth.test/magic-link');
  assert.deepEqual(calls, [
    ['getUserById', 'proof-1'],
    ['generateLink', {
      type: 'magiclink',
      email: 'canonical@example.test',
      options: { redirectTo: 'https://proofready.test/class' },
    }],
  ]);
}

{
  let generated = false;
  const getClient = () => ({
    auth: {
      admin: {
        async getUserById() {
          return {
            data: { user: null },
            error: { message: 'synthetic lookup failure' },
          };
        },
        async generateLink() {
          generated = true;
          throw new Error('must not generate');
        },
      },
    },
  });

  await assert.rejects(
    generateLoginUrlForUser('proof-1', 'https://proofready.test/class', getClient as any),
    /login user lookup failed: synthetic lookup failure/,
  );
  assert.equal(generated, false);
}

{
  const getClient = () => ({
    auth: {
      admin: {
        async getUserById() {
          return {
            data: { user: { id: 'proof-1', email: 'canonical@example.test' } },
            error: null,
          };
        },
        async generateLink() {
          return {
            data: {
              user: { id: 'different-user' },
              properties: { action_link: 'https://auth.test/wrong-user' },
            },
            error: null,
          };
        },
      },
    },
  });

  await assert.rejects(
    generateLoginUrlForUser('proof-1', 'https://proofready.test/class', getClient as any),
    /generateLink identity mismatch/,
  );
}

console.log('LTI user-provision checks passed.');
