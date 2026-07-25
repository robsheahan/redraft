-- ProofReady Row-Level Security policies.
-- Run this once in the Supabase SQL editor (Project → SQL Editor → New query).
-- Safe to re-run: table creation is conditional and policy drops/revokes are
-- idempotent.
--
-- Context:
-- * Application data flows through authenticated API routes using the
--   service-role key. Browser roles receive no privileges on the base tables.
-- * The API returns role-scoped projections, so applying this script should not
--   break a supported browser flow.

-- =========================================================================
-- 1. Enable RLS on the server-only application tables
-- =========================================================================

alter table public.submissions enable row level security;
alter table public.tasks       enable row level security;
alter table public.classes     enable row level security;
alter table public.class_members enable row level security;

-- =========================================================================
-- 2. submissions: server-only base table.
--
-- Row-level ownership is not enough here because an owner could still select
-- teacher-only JSON columns from their row. All legitimate submission access
-- goes through service-role API routes that return role-scoped projections.
-- Browser database roles therefore receive no base-table privileges.
-- =========================================================================

drop policy if exists "students read own submissions"        on public.submissions;
drop policy if exists "students insert own submissions"      on public.submissions;
drop policy if exists "students update own submissions"      on public.submissions;
drop policy if exists "teachers read submissions to own tasks" on public.submissions;

revoke all privileges on table public.submissions from anon, authenticated;
grant select, insert, update, delete on table public.submissions to service_role;

-- =========================================================================
-- 3. Classes, memberships and tasks: server-only base tables.
--
-- Browser flows use /api/class and /api/task. Row ownership is not an
-- authoritative teacher-role check, and these rows contain fields that require
-- role-scoped projections. Revoke browser access and leave service-role routes
-- as the only data boundary.
-- =========================================================================

drop policy if exists "teachers manage own tasks"  on public.tasks;
drop policy if exists "teachers read own tasks"    on public.tasks;
drop policy if exists "teachers insert own tasks"  on public.tasks;
drop policy if exists "teachers update own tasks"  on public.tasks;
drop policy if exists "teachers delete own tasks"  on public.tasks;

drop policy if exists "teachers read own classes" on public.classes;
drop policy if exists "teachers insert own classes" on public.classes;
drop policy if exists "teachers update own classes" on public.classes;
drop policy if exists "teachers delete own classes" on public.classes;
drop policy if exists "members read their classes" on public.classes;

drop policy if exists "students read own memberships" on public.class_members;
drop policy if exists "students insert own membership" on public.class_members;
drop policy if exists "students delete own membership" on public.class_members;
drop policy if exists "teachers read memberships in own classes" on public.class_members;
drop policy if exists "teachers delete memberships in own classes" on public.class_members;

revoke all privileges on table
  public.classes,
  public.class_members,
  public.tasks
from anon, authenticated;

grant select, insert, update, delete on table
  public.classes,
  public.class_members,
  public.tasks
to service_role;

-- =========================================================================
-- 4. Rate-limit log table (used by lib/rate-limit.ts to enforce per-user
--    and global spend limits on the generate-feedback endpoint).
-- =========================================================================

create table if not exists public.api_call_log (
  id          bigserial primary key,
  user_id     uuid,
  endpoint    text not null,
  created_at  timestamptz not null default now()
);

create index if not exists api_call_log_user_created_idx
  on public.api_call_log (user_id, created_at desc);

create index if not exists api_call_log_created_idx
  on public.api_call_log (created_at desc);

alter table public.api_call_log enable row level security;

-- Only the service role (which bypasses RLS) writes to this table.
-- Clients have no access.
drop policy if exists "api call log no client access" on public.api_call_log;
create policy "api call log no client access"
  on public.api_call_log for all
  using ( false )
  with check ( false );

-- =========================================================================
-- Post-run sanity checks. Running these should NOT return rows that expose
-- another user's data. If they do, stop and investigate.
-- =========================================================================

-- As any anon/authenticated Data API caller, selecting or mutating submissions
-- should return PostgreSQL 42501 (permission denied). Server routes using the
-- service role must continue to work.
