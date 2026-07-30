import { getServiceAccessToken, SCOPE_NRPS } from './service-auth.js';
import { provisionUser, LtiAccountLinkRequiredError } from './user-provision.js';
import { enrolStudent } from './course-provision.js';
import type { LtiPlatform } from './config.js';
import { roleFromLtiRoles } from './roles.js';
import { captureError } from '../sentry.js';

type NrpsMember = {
  status: 'Active' | 'Inactive';
  name?: string;
  given_name?: string;
  family_name?: string;
  email?: string;
  user_id: string;
  roles: string[];
};

export type RosterSyncResult = {
  enrolled: number;
  skippedNoEmail: number;
  skippedLinkRequired: number;
  skippedErrors: number;
};

export type SyncRosterDependencies = {
  getServiceAccessToken: typeof getServiceAccessToken;
  fetch: typeof fetch;
  provisionUser: typeof provisionUser;
  enrolStudent: typeof enrolStudent;
  captureError: typeof captureError;
  log: typeof console.log;
  warn: typeof console.warn;
};

const defaultDependencies: SyncRosterDependencies = {
  getServiceAccessToken,
  fetch,
  provisionUser,
  enrolStudent,
  captureError,
  log: console.log,
  warn: console.warn,
};

export async function syncRoster(opts: {
  platform: LtiPlatform;
  classId: string;
  membershipsUrl: string;
}, dependencies: SyncRosterDependencies = defaultDependencies): Promise<RosterSyncResult> {
  const token = await dependencies.getServiceAccessToken(opts.platform, [SCOPE_NRPS]);

  let next: string | null = opts.membershipsUrl;
  let enrolled = 0;
  let skippedNoEmail = 0;
  let skippedLinkRequired = 0;
  let skippedErrors = 0;

  while (next) {
    const res = await dependencies.fetch(next, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.ims.lti-nrps.v2.membershipcontainer+json',
      },
    });
    if (!res.ok) throw new Error(`NRPS fetch failed: ${res.status} ${await res.text()}`);
    const body = await res.json() as { members?: NrpsMember[] };
    const members = body.members ?? [];

    for (const m of members) {
      if (m.status !== 'Active') continue;
      const role = roleFromLtiRoles(m.roles);
      if (role !== 'student') continue;
      const email = m.email?.trim().toLowerCase();
      if (!email) { skippedNoEmail++; continue; }

      const displayName = m.name || [m.given_name, m.family_name].filter(Boolean).join(' ') || email;
      // One problematic member (e.g. an email already owned by a pre-existing
      // self-signup account → LtiAccountLinkRequiredError) must not abort the
      // whole sync — skip them and keep provisioning the rest of the roster.
      try {
        const provision = await dependencies.provisionUser({
          platformId: opts.platform.id,
          canvasUserId: m.user_id,
          email,
          displayName,
          role: 'student',
        });
        await dependencies.enrolStudent(opts.classId, provision.userId);
        enrolled++;
      } catch (err) {
        if (err instanceof LtiAccountLinkRequiredError) {
          // Expected, consent-required state: the student links their existing
          // account through their own launch. Keep it out of the error count so
          // a healthy partial sync does not create a synthetic Sentry incident.
          skippedLinkRequired++;
          dependencies.warn('[lti] roster sync: member pending account link', {
            platform: opts.platform.id,
            canvas_user_id: m.user_id,
            class_id: opts.classId,
          });
        } else {
          skippedErrors++;
          dependencies.captureError(err, {
            stage: 'roster-sync-member',
            platform: opts.platform.id,
            canvas_user_id: m.user_id,
            class_id: opts.classId,
          });
        }
      }
    }

    const link = res.headers.get('Link');
    next = parseNextLink(link);
  }

  const summary = {
    enrolled,
    skippedNoEmail,
    skippedLinkRequired,
    skippedErrors,
    classId: opts.classId,
    platform: opts.platform.id,
  };
  dependencies.log('[lti] roster sync summary', JSON.stringify(summary));

  return { enrolled, skippedNoEmail, skippedLinkRequired, skippedErrors };
}

function parseNextLink(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  const parts = linkHeader.split(',');
  for (const p of parts) {
    const match = p.match(/<([^>]+)>\s*;\s*rel="?next"?/);
    if (match) return match[1];
  }
  return null;
}
