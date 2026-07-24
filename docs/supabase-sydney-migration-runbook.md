# Supabase Tokyo → Sydney migration runbook

**Status:** production cutover completed and verified on 25 July 2026.
ProofReady production now uses project `ucshuzmgrsiktjzhhrdv` in Oceania
(Sydney), `ap-southeast-2`. The former project `jcxcbqsxshlwwvxlyyfd` remains
intact in Northeast Asia (Tokyo) for rollback only, with public-table DML
revoked from `anon` and `authenticated`. Do not delete it until the rollback
window has closed.

## Why this is a new-project migration

Supabase projects are bound to their provisioned infrastructure region. The
official region-change guidance requires creating a new project in the desired
region and migrating into it:

- [Change Project Region](https://supabase.com/docs/guides/troubleshooting/change-project-region-eWJo5Z)
- [Available regions](https://supabase.com/docs/guides/platform/regions)
- [Migrating within Supabase](https://supabase.com/docs/guides/platform/migrating-within-supabase)

The dashboard's “Restore to a new project” clone flow is not a cross-region
shortcut: Supabase documents that clones remain in the source region. Use a new
Sydney project plus the supported migration path instead.

## Scope that must move

1. PostgreSQL schemas, data, indexes, functions, triggers, grants and RLS.
2. `auth.users`, including password hashes and authoritative `app_metadata.role`.
3. Storage bucket definitions, metadata **and the actual objects** in
   `attachments` and `resources`.
4. Auth settings: site URL, redirect allow-list, Google OAuth credentials,
   email templates and password-reset behavior.
5. Database extensions/settings and the `api_call_log` maintenance cron job.
6. Project API URL and keys used by Vercel and the static frontend.

Supabase database backups do not contain Storage objects; copying only the
database leaves bucket metadata pointing at files that do not exist. See
[Database Backups](https://supabase.com/docs/guides/platform/backups) and
[Restore Dashboard backup](https://supabase.com/docs/guides/platform/migrating-within-supabase/dashboard-restore).

## Preparation

- Schedule a school-approved maintenance window and name a rollback owner.
- Confirm the source has a fresh recoverable backup.
- Inventory row counts for every application table plus `auth.users`.
- Inventory both Storage buckets: object count and total bytes.
- Capture the live schema before cutover (`supabase db pull` or supported
  dump/restore workflow). The repository's historical migrations under
  `scripts/` are not by themselves proof of the current live schema.
- Confirm every pending migration is either applied or deliberately excluded.
- Create the destination project in **Oceania (Sydney), `ap-southeast-2`**.
- Recreate non-database project configuration in the destination.

## Rehearsal

Perform a full rehearsal into the new Sydney project before touching
production:

1. Restore database schema and data, including `auth`.
2. Copy actual Storage objects and recreate bucket privacy settings.
3. Apply/verify the authoritative-role RPC migration in
   `supabase/migrations/20260724000000_authoritative_role_rpcs.sql`.
4. Reconfigure Google OAuth, redirect URLs, SMTP/email settings, extensions and
   scheduled maintenance.
5. Point a preview deployment at the destination using preview-only secrets.
6. Run the verification matrix below.
7. Destroy or isolate the rehearsal project only after evidence is retained.

Existing sessions depend on the JWT signing configuration. Supabase documents
that a different JWT secret invalidates existing tokens, while reusing the
source secret can preserve them. Prefer a planned re-login unless preserving
the old signing secret has been explicitly security-reviewed. See
[Migrating Auth Users Between Supabase Projects](https://supabase.com/docs/guides/troubleshooting/migrating-auth-users-between-projects).

## Production cutover

1. Announce maintenance and block writes.
2. Take the final source backup/dump and record source row/object counts.
3. Restore the final delta or repeat the rehearsed migration into Sydney.
4. Copy/verify Storage objects.
5. Update Vercel production environment variables:
   `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `SUPABASE_ANON_KEY` where used, and
   any Supabase site/reset configuration.
6. Update the static client values in `public/js/app.js`.
7. Update the public resources Storage URL in `public/index.html`.
8. Deploy, wait for Vercel **Ready**, and verify `/health` reports that SHA.
9. Run the verification matrix before reopening writes.

Keep the Tokyo project intact and read-only through the rollback window. Do not
delete it as part of cutover.

## Verification matrix

- Row counts match for every application table and `auth.users`.
- Storage object counts, paths and representative downloads match.
- Existing email/password and Google users can authenticate as expected.
- `app_metadata.role` is present for every teacher/student account.
- Teacher creates, publishes, edits and opens a task.
- Student joins a class, autosaves, submits and reads only their own work.
- Essay and maths feedback paths complete.
- Teacher marking and Canvas grade passback complete.
- Signed task/submission attachment upload and download work.
- Teacher, leader and admin insights stay within their intended scope.
- Password reset email and recovery redirect work.
- LTI login, deep linking, roster sync and task launch work.
- `npm run typecheck`, `npm run test-static`,
  `npm run test-lesson-safety`, `npm run test-provider-routing`, and
  `npm run test-lti-core` pass against the cutover code.

## Restoring Australian-residency copy

Only after the production project ref, dashboard region, database connection
host, stored objects and live smoke tests all confirm Sydney:

1. Update the compliance, privacy, student disclosure, pitch and handover copy.
2. Replace any previously exported PDF/deck artifacts carrying the Tokyo
   disclosure.
3. Change `PROJECT_OVERVIEW.md` from an open issue to a dated, evidenced
   completion note.
4. Keep the exact provider/region wording factual; do not generalise Vercel's
   Sydney function region into a claim about every sub-processor.
