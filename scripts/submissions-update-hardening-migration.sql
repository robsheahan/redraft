-- M4 — submissions Data API hardening (grade + hidden-analysis integrity).
-- Run once in the Supabase SQL editor. Safe to re-run.
--
-- THE HOLE: the "students update own submissions" RLS policy
--   (rls-policies.sql) was `using/with check (auth.uid() = student_id)` with NO
--   column restriction. Any holder of the public anon key, authenticated as a
--   student, could UPDATE *any* column of their own submission rows via
--   PostgREST — including teacher-owned grading fields: total_mark, graded_at,
--   graded_by, feedback, teacher_comment, criterion_marks, teacher_annotations,
--   skill_assessment. Forged marks would surface in the teacher markbook and in
--   school insights.
--
-- WHY REMOVING DIRECT ACCESS IS SAFE: every submission read/write goes through
-- a service-role API route. Those routes return role-scoped projections; the
-- browser has no legitimate Data API dependency on the base table.

alter table public.submissions enable row level security;

-- Drop every legacy client policy. Row ownership cannot hide sensitive columns
-- such as silent feedback, skill_assessment, or pre-grade question_marks.
drop policy if exists "students read own submissions" on public.submissions;
drop policy if exists "students insert own submissions" on public.submissions;
drop policy if exists "students update own submissions" on public.submissions;
drop policy if exists "teachers read submissions to own tasks" on public.submissions;

-- Defence in depth at the privilege layer.
revoke all privileges on table public.submissions from anon, authenticated;
grant select, insert, update, delete on table public.submissions to service_role;

-- ---------------------------------------------------------------------------
-- Verify (run these after; both should confirm the lockdown):
--   -- no client policy on submissions remains:
--   select policyname, cmd from pg_policies
--     where schemaname = 'public' and tablename = 'submissions';
--   -- anon/authenticated have no table privilege on submissions:
--   select grantee, privilege_type from information_schema.role_table_grants
--     where table_schema = 'public' and table_name = 'submissions'
--       and grantee in ('anon', 'authenticated');
-- ---------------------------------------------------------------------------
