-- Rollback companion for supabase-tokyo-write-freeze.sql.
-- The 25 July 2026 frozen schema hash showed ALL privileges for anon and
-- authenticated on every public table except UPDATE on submissions.

GRANT ALL PRIVILEGES
ON ALL TABLES IN SCHEMA public
TO anon, authenticated;

REVOKE UPDATE
ON TABLE public.submissions
FROM anon, authenticated;

-- Server-only application tables stay locked even during a rollback unfreeze.
-- Browser flows use authenticated /api routes, not direct Data API access.
REVOKE ALL PRIVILEGES
ON TABLE
  public.submissions,
  public.student_profile_synthesis,
  public.student_skill_profile,
  public.skill_observations,
  public.draft_autosaves
FROM anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE
ON TABLE
  public.submissions,
  public.student_profile_synthesis,
  public.student_skill_profile,
  public.skill_observations,
  public.draft_autosaves
TO service_role;

GRANT ALL PRIVILEGES
ON ALL SEQUENCES IN SCHEMA public
TO anon, authenticated;
