# Supabase Sydney migration execution record

**Started:** 24 July 2026
**Production cutover completed:** 25 July 2026
**Source project:** `jcxcbqsxshlwwvxlyyfd`
**Source region:** AWS `ap-northeast-1` (Northeast Asia / Tokyo)
**Target region:** AWS `ap-southeast-2` (Oceania / Sydney)
**Strategy:** rehearsal first, followed by an approved write-frozen cutover

This is the operational record for
`docs/supabase-sydney-migration-runbook.md`. It contains no passwords, access
tokens or API keys.

## Source inventory

Captured read-only at `2026-07-24T06:23:27Z`.

### Authentication

| Check | Source value |
|---|---:|
| Auth users | 268 |
| Students (`app_metadata.role`) | 242 |
| Teachers (`app_metadata.role`) | 26 |
| Users missing authoritative role | 0 |
| Email-provider users | 256 |
| Google-provider users | 12 |

Email and Google sign-in are enabled. Anonymous, phone and other third-party
providers are disabled. Email confirmation is required.

### Public-schema row counts

| Table | Rows |
|---|---:|
| `api_call_log` | 50 |
| `class_members` | 229 |
| `classes` | 38 |
| `draft_autosaves` | 12 |
| `lti_course_mappings` | 20 |
| `lti_dl_sessions` | 0 |
| `lti_link_requests` | 0 |
| `lti_nonces` | 1 |
| `lti_platforms` | 1 |
| `lti_user_mappings` | 220 |
| `school_insights_cards` | 4 |
| `school_members` | 5 |
| `schools` | 3 |
| `skill_observations` | 186 |
| `student_profile_synthesis` | 1 |
| `student_skill_profile` | 90 |
| `submissions` | 82 |
| `task_activities` | 0 |
| `tasks` | 31 |
| `teacher_insights_cards` | 5 |

Exposed database functions:

- `get_user_info`
- `get_users_by_email_domain`
- `lti_find_user_by_email`

### Storage

| Bucket | Public | Objects | Bytes | Aggregate manifest SHA-256 |
|---|---|---:|---:|---|
| `attachments` | No | 1 | 29,176 | `f66c3ad7a86468bfe4b4107b2e37e4084cc6cdfdbbe58a4859b9ac14c50b37c1` |
| `resources` | Yes | 1 | 23,659,303 | `5e8f523cdd1bd7fabbe3cbb9c70bdb80035ba7c48f469bbeacde22f28e416cd4` |

The manifest hashes cover each object's path, byte length and content SHA-256,
sorted by path. Target values must match before cutover.

## Local readiness

- [x] Supabase CLI installed (`2.75.0`)
- [x] PostgreSQL client installed (`psql` / `pg_dump` `18.4`)
- [x] Source API credentials available locally
- [x] Source database, Auth and Storage aggregate inventory captured
- [x] Supabase CLI account session available
- [x] Source database access verified through a short-lived CLI login role
- [x] Logical database/Auth backup created and row counts verified
- [x] Actual Storage objects downloaded and hashes verified
- [x] Sydney rehearsal project created
- [x] Rehearsal database restored
- [x] Rehearsal Storage objects copied and hashes matched
- [x] Compatible Auth/SMTP/provider configuration copied
- [x] Preview deployment verified
- [x] Production maintenance window approved
- [x] Final cutover approved

## Sydney rehearsal project

| Property | Value |
|---|---|
| Project name | `proofready-sydney-rehearsal` |
| Project ref | `ucshuzmgrsiktjzhhrdv` |
| Region | AWS `ap-southeast-2` (Oceania / Sydney) |
| PostgreSQL | `17.6` |
| Status | `ACTIVE_HEALTHY` |
| Stable preview | `https://proofready-sydney-rehearsal.vercel.app` |
| Verified deployment | `https://redraft-i0gbzdrv6-robs-projects-8c2fff67.vercel.app` |

The target database password and API keys are stored in macOS Keychain. They
were never printed or written to this repository. The preview is covered by
the Vercel project's deployment protection; authenticated CLI checks used a
project-scoped protection-bypass token.

## Rehearsal restore and configuration

- The logical schema/data/Auth restore completed as one transaction.
- Both Storage objects were uploaded, re-downloaded and content-hash verified.
- `supabase/migrations/20260724000000_authoritative_role_rpcs.sql` was applied.
- `scripts/api-call-log-maintenance.sql` was applied.
- `pg_cron` is installed with exactly one `prune-api-call-log` job at
  `17 * * * *`.
- The role RPC reads authoritative `app_metadata` only.
- Email confirmation, Google client/configuration, custom SMTP configuration,
  mail templates, rate limits and compatible Auth behavior were copied through
  the Management API. Supabase returns configured secret values as SHA-256
  digests, so the Google client secret and Resend SMTP password cannot be moved
  this way. Both secrets were manually re-entered; a digest-only comparison
  confirmed that both Sydney values replaced the earlier invalid copied
  digests without exposing either secret.
- The rehearsal Site URL and redirect allow-list point only to the stable
  rehearsal preview.
- The target uses its own JWT signing configuration. Production cutover should
  therefore include a planned re-login; the Tokyo signing secret was not copied.

## Rehearsal verification

Final post-smoke inventory:

| Check | Tokyo source | Sydney rehearsal | Result |
|---|---:|---:|---|
| Public tables | 20 | 20 | Match |
| Auth users | 268 | 268 | Match |
| Storage buckets | 2 | 2 | Match |
| Storage objects | 2 | 2 | Match |

The full table-count map, RPC list, Auth role/provider aggregates, bucket
configuration, object byte counts and manifest hashes are deeply equal. The
final inventory was captured after deleting all temporary smoke-test users and
rate-limit rows.

Additional checks:

- [x] TypeScript typecheck
- [x] Static invariants
- [x] Lesson Builder safety tests
- [x] Provider routing and fallback tests
- [x] LTI core tests
- [x] Preview `/health` reports `env: preview`
- [x] Browser bundle contains only the Sydney project ref
- [x] Sydney-issued password token accepted by the protected preview API
- [x] Required-auth endpoint rejects an anonymous request
- [x] Sydney PostgREST and public Storage object reachable
- [x] Live protected teacher AI request returned a non-empty five-band rubric
- [x] Temporary Auth users and rate-limit rows removed after live checks
- [x] Google OAuth callback accepted by Google
- [x] Headless browser email/password login reached the student dashboard
- [x] Browser dashboard class and submission APIs returned HTTP 200
- [x] Temporary browser profile and Auth user removed after browser checks
- [x] Supabase accepted a password-recovery request through the Sydney Resend
  SMTP configuration using Resend's simulated-delivery address
- [x] Browser walkthrough with an existing Google user
- [ ] Canvas/LTI external-system acceptance
- [x] Password-reset delivery and recovery-link walkthrough with a disposable
  account

## Rehearsal Auth acceptance

Google accepts the Sydney callback below; the automated test reaches the Google
sign-in page without `redirect_uri_mismatch`:

`https://ucshuzmgrsiktjzhhrdv.supabase.co/auth/v1/callback`

The first actual Google-account consent reached the callback, but Sydney Auth
logs reported Google `invalid_client` because the source Management API had
returned only a non-portable SHA-256 digest. A real Google client secret
replaced that invalid value. The repeated existing-user walkthrough then
completed successfully: Sydney Auth logged a Google login and a successful
`/callback` redirect.

The source SMTP host is `smtp.resend.com`. A new Resend SMTP password has now
replaced the non-portable source digest, and Supabase accepted a recovery
request sent to Resend's safe simulated-delivery address. A separate disposable
account test followed a fresh recovery link to the rehearsal `/reset.html`,
established the recovery session, updated the password, signed in with the new
password and deleted the account afterward. Canvas acceptance needs access to
the external Canvas environment; its production URLs do not change in this
migration, so the final LTI smoke test can run immediately after the production
deployment.

Do not paste the database password, access token, OAuth secret or service keys
into this file, source control or chat.

## Production cutover — 25 July 2026

Explicit approval was received before any production mutation. The previous
production state was retained as a rollback anchor:

- deployment: `dpl_EmwyxuN9BohPYSTQFPkR9EtsmTjC`
- immutable URL:
  `https://redraft-kq76tj8yv-robs-projects-8c2fff67.vercel.app`
- production environment snapshot:
  `/private/tmp/proofready-supabase-cutover-20260725/vercel-production-before.env`

The verified maintenance deployment
`https://redraft-91xt82mju-robs-projects-8c2fff67.vercel.app`
returned HTTP 503 for both static and API routes before the final source
capture. The application therefore stopped accepting writes through
`proofready.app` and `api.proofready.app` during the final migration.

### Final frozen source and apply

- Tokyo remained on the unchanged rehearsal schema.
- The final logical dump contains 47 restorable Auth/public/Storage-metadata
  tables.
- Sydney's restorable data was replaced atomically in one PostgreSQL
  transaction; any COPY failure would have rolled the truncate and restore
  back together.
- Both Storage objects were uploaded, downloaded and byte-hash verified.
- All 20 public-table row counts **and canonical content hashes** matched.
- Auth aggregates matched: 268 users, 242 students, 26 teachers, 256 email
  identities, 12 Google identities and zero missing authoritative roles.
- Both Storage bucket manifests matched exactly.

Final private backup:

| Artifact | Bytes | SHA-256 |
|---|---:|---|
| `roles.sql` | 297 | `25873cec56a2cc6514e204f420231777f85c03da818caa7090cdcdfa89776ecd` |
| `schema.sql` | 42,257 | `3b5ba7fba0961d074bf7226982872e47c291403e08b5b20379c56ad289283d0f` |
| `data.sql` | 2,089,296 | `01749f381696c43edd0682a66df4b6379f27f98f00a28abe18a3065544e634de` |
| `storage-manifest.json` | 1,285 | `91e3b146bd47887ec88692489363016310272c708f37a5f67954db19827089c8` |

The files are under the private `0700` directory
`/private/tmp/proofready-supabase-cutover-20260725/tokyo-final-freeze-backup`;
SQL/data files are mode `0600`.

### Production switch

- Sydney Auth Site URL and redirect allow-list now use
  `https://proofready.app`.
- Google and SMTP secrets remained the manually entered, verified values.
- Persistent Vercel `SUPABASE_URL`, service key, anon key, Auth Site URL and
  site origin were changed to Sydney and re-pulled for exact, non-secret
  verification.
- The deployed browser bundle contains only the Sydney project ref and Sydney
  public anon key; the walkthrough Storage URL points to Sydney.
- Local `public/js/app.js` and `public/index.html` were mechanically updated so
  a future deployment cannot revert to Tokyo.
- The Sydney cutover deployment
  `dpl_EjLyWvrqigwLAYeCyEqRxskeDQnV`
  (`https://redraft-l9kn6f3rq-robs-projects-8c2fff67.vercel.app`) passed the
  complete production smoke suite before promotion.
- Final production deployment:
  `dpl_A38KqCDYHCT4A7TKAUgubg63V1LX`
  (`https://redraft-fcgqt13h8-robs-projects-8c2fff67.vercel.app`). This
  follow-up contains the same verified Sydney runtime plus the dated Sydney
  residency wording and refreshed exported PDFs.
- `proofready.app` and `api.proofready.app` resolve to that Ready deployment.

The CLI deployment was staged outside `.git` so `/health` correctly reports an
empty Git SHA; the immutable Vercel deployment ID above is the release
identifier for this cutover. A later deployment from a committed tree should
restore SHA reporting.

### Production verification

- [x] `/health` returns HTTP 200, `ok: true`, `env: production`
- [x] Sydney-only browser bundle and public Storage URL
- [x] Anonymous protected-route rejection
- [x] Sydney-issued token accepted by production class and markbook APIs
- [x] Production CORS origin is exactly `https://proofready.app`
- [x] Public Storage object reachable from Sydney
- [x] Live protected five-band AI generation
- [x] Headless Chrome password login reached `/student.html`
- [x] Browser class and submission APIs returned HTTP 200 after their 204
  preflights, with no failed application responses
- [x] Google provider redirect reaches Google with the Sydney callback
  authorised and no `redirect_uri_mismatch`
- [x] Existing production Google user completed OAuth login; Sydney Auth logged
  `provider=google` and a successful `/callback` redirect from
  `https://proofready.app` on 25 July 2026
- [x] Production SMTP simulated delivery accepted
- [x] Recovery link reached production `/reset.html`, established a session,
  changed the password and permitted a new-password login
- [x] Production LTI protocol smoke: 8 passed, 0 failed (JWKS, PCS platform,
  Canvas OIDC redirect, nonce persistence and consent-link safety)
- [x] Every disposable Auth user, rate-limit row, nonce and link request removed
- [x] Final post-smoke public counts/hashes, Auth aggregates and Storage
  manifests still match the frozen Tokyo source

An authorised PCS teacher/student Canvas walkthrough is still required for the
external assignment/deep-link/launch/grade-passback acceptance described in
`docs/canvas-pcs-acceptance-and-roadmap.md`. That is an external-system
acceptance item, not a database-cutover blocker.

The Tokyo project has **not** been deleted or paused. After the final frozen
backup, application-table DML privileges were revoked from `anon` and
`authenticated` so stale clients cannot fork production data. The assertion in
`scripts/supabase-tokyo-write-freeze.sql` confirmed that no public-table write
grant remained. `scripts/supabase-tokyo-write-unfreeze.sql` restores the
unchanged 25 July grant shape if rollback is authorised. Keep Tokyo intact
through the rollback window. Users should expect one fresh sign-in because the
Sydney project has its own JWT signing configuration.

## Rehearsal backup artifacts

Created in a private (`0700`) temporary directory. SQL and manifest files are
mode `0600`; the directory and object paths are intentionally not committed.

| Artifact | Bytes | SHA-256 |
|---|---:|---|
| `roles.sql` | 297 | `25873cec56a2cc6514e204f420231777f85c03da818caa7090cdcdfa89776ecd` |
| `schema.sql` | 42,257 | `3b5ba7fba0961d074bf7226982872e47c291403e08b5b20379c56ad289283d0f` |
| `data.sql` | 2,088,892 | `5e0ca3b378956483c30cf5a8b6a47f25a65213e503f5197c28371fc0ab585975` |
| `storage-manifest.json` | 1,285 | `b7bc6d5c7a8b67c40736acbaf9c241c2518196393ec4f45cc588cac670f29c3e` |

The data dump contains 268 `auth.users`, 269 `auth.identities`, both Storage
metadata rows and row counts matching every public table in the source
inventory.

Source platform configuration captured so far:

- project status `ACTIVE_HEALTHY`, PostgreSQL `17.6`
- no physical backup/PITR restore points exposed by the CLI
- WAL-G enabled
- SSL enforcement is currently off
- no Postgres configuration overrides
- no Edge Functions or project secrets
- database network access currently allows all IPv4/IPv6 addresses
- no custom Supabase domain
