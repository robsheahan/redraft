-- Rollback companion for supabase-tokyo-write-freeze.sql.
-- The 25 July 2026 frozen schema hash showed ALL privileges for anon and
-- authenticated on every public table except UPDATE on submissions.

GRANT ALL PRIVILEGES
ON ALL TABLES IN SCHEMA public
TO anon, authenticated;

REVOKE UPDATE
ON TABLE public.submissions
FROM anon, authenticated;

GRANT ALL PRIVILEGES
ON ALL SEQUENCES IN SCHEMA public
TO anon, authenticated;
