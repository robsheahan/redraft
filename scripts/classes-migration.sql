-- Classes redesign — migration.
-- Run once in Supabase SQL Editor (Project → SQL Editor → New query).
-- This is DESTRUCTIVE of existing pilot data (tasks + submissions). Rob confirmed
-- that's OK because the existing rows are test data.

-- =========================================================================
-- 1. Wipe existing task/submission data
-- =========================================================================

delete from public.submissions;
delete from public.tasks;

-- =========================================================================
-- 2. Create classes + class_members tables
-- =========================================================================

create table if not exists public.classes (
  id           uuid primary key default gen_random_uuid(),
  code         text unique not null,
  teacher_id   uuid not null,
  name         text not null,
  course       text,
  archived_at  timestamptz,
  created_at   timestamptz not null default now()
);

create index if not exists classes_teacher_idx on public.classes (teacher_id);
create index if not exists classes_code_idx on public.classes (code);

create table if not exists public.class_members (
  class_id    uuid not null references public.classes(id) on delete cascade,
  student_id  uuid not null,
  joined_at   timestamptz not null default now(),
  primary key (class_id, student_id)
);

create index if not exists class_members_student_idx on public.class_members (student_id);

-- =========================================================================
-- 3. Drop old RLS policies that reference tasks.code, so we can drop the column.
--    The new versions are recreated in section 6 below against the new schema.
-- =========================================================================

drop policy if exists "teachers read submissions to own tasks" on public.submissions;
drop policy if exists "students insert own submissions"        on public.submissions;

-- =========================================================================
-- 4. Reshape tasks: add class_id + published_at, drop code + class_name
-- =========================================================================

alter table public.tasks add column if not exists class_id uuid references public.classes(id) on delete cascade;
alter table public.tasks add column if not exists published_at timestamptz;
alter table public.tasks drop column if exists class_name;
alter table public.tasks drop column if exists code;

create index if not exists tasks_class_idx on public.tasks (class_id);

-- =========================================================================
-- 4. Reshape submissions: task_code → task_id
-- =========================================================================

alter table public.submissions drop column if exists task_code;
alter table public.submissions add column if not exists task_id uuid references public.tasks(id) on delete cascade;

create index if not exists submissions_task_idx on public.submissions (task_id);

-- =========================================================================
-- 5. Server-only class/task base tables
--
-- Every browser flow uses /api/class and /api/task. An auth.uid() =
-- teacher_id policy cannot prove that the caller has the service-controlled
-- teacher role, so row ownership is not a safe authorization boundary.
-- =========================================================================

alter table public.classes enable row level security;
alter table public.class_members enable row level security;
alter table public.tasks enable row level security;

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

drop policy if exists "teachers manage own tasks" on public.tasks;
drop policy if exists "teachers read own tasks" on public.tasks;
drop policy if exists "teachers insert own tasks" on public.tasks;
drop policy if exists "teachers update own tasks" on public.tasks;
drop policy if exists "teachers delete own tasks" on public.tasks;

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
-- 6. Lock down submissions too
-- =========================================================================

-- Submissions are written only through service-role API routes. Browser roles
-- must not reach the base table because it also contains teacher-only feedback,
-- diagnostics and pre-grade correctness data.
drop policy if exists "students read own submissions" on public.submissions;
drop policy if exists "students insert own submissions" on public.submissions;
drop policy if exists "students update own submissions" on public.submissions;
drop policy if exists "teachers read submissions to own tasks" on public.submissions;
revoke all privileges on table public.submissions from anon, authenticated;
grant select, insert, update, delete on table public.submissions to service_role;
