-- Remote migration history: 20260725045058_lockdown_submissions_data_api.
-- Core class/task records, student work and derived per-student analytics are
-- internal application data.
--
-- Every legitimate read/write is performed by an authenticated Vercel route
-- using the service role. Browser roles must not reach these base tables:
-- row-level ownership cannot hide teacher-only columns from the row owner, and
-- an auth.uid() = teacher_id policy cannot prove that the caller holds the
-- service-controlled teacher role. The derived profile tables also include
-- marked/quick-task signals that are deliberately silent for students.

alter table public.classes enable row level security;
alter table public.class_members enable row level security;
alter table public.tasks enable row level security;
alter table public.submissions enable row level security;
alter table public.student_profile_synthesis enable row level security;
alter table public.student_skill_profile enable row level security;
alter table public.skill_observations enable row level security;
alter table public.draft_autosaves enable row level security;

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
drop policy if exists "students read own submissions" on public.submissions;
drop policy if exists "students insert own submissions" on public.submissions;
drop policy if exists "students update own submissions" on public.submissions;
drop policy if exists "teachers read submissions to own tasks" on public.submissions;
drop policy if exists "student reads own profile" on public.student_profile_synthesis;
drop policy if exists "student reads own skill profile" on public.student_skill_profile;
drop policy if exists "students read own autosaves" on public.draft_autosaves;
drop policy if exists "students insert own autosaves" on public.draft_autosaves;
drop policy if exists "students update own autosaves" on public.draft_autosaves;
drop policy if exists "students delete own autosaves" on public.draft_autosaves;

-- These tables are deliberately server-only, so remove any unrecognised
-- client-era policy as well as the known names above. Keeping this scoped to
-- the explicit allow-list makes the operation deterministic and auditable.
do $$
declare
  policy_row record;
begin
  for policy_row in
    select schemaname, tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and tablename = any (array[
        'classes',
        'class_members',
        'tasks',
        'submissions',
        'student_profile_synthesis',
        'student_skill_profile',
        'skill_observations',
        'draft_autosaves'
      ])
  loop
    execute format(
      'drop policy if exists %I on %I.%I',
      policy_row.policyname,
      policy_row.schemaname,
      policy_row.tablename
    );
  end loop;
end
$$;

revoke all privileges on table
  public.classes,
  public.class_members,
  public.tasks,
  public.submissions,
  public.student_profile_synthesis,
  public.student_skill_profile,
  public.skill_observations,
  public.draft_autosaves
from anon, authenticated;

-- Keep the server contract explicit. service_role bypasses RLS, but still
-- requires ordinary table privileges.
grant select, insert, update, delete on table
  public.classes,
  public.class_members,
  public.tasks,
  public.submissions,
  public.student_profile_synthesis,
  public.student_skill_profile,
  public.skill_observations,
  public.draft_autosaves
to service_role;

-- This obsolete SECURITY DEFINER RPC exposes auth user ids + raw_user_meta_data
-- and has no application callers. Drop the latent Data API surface entirely.
drop function if exists public.lti_find_user_by_email(text);

-- Fail the migration if either browser role can still read or forge rows, if a
-- legacy client policy survived, or if the server lost required CRUD access.
do $$
declare
  protected_table text;
begin
  foreach protected_table in array array[
    'public.classes',
    'public.class_members',
    'public.tasks',
    'public.submissions',
    'public.student_profile_synthesis',
    'public.student_skill_profile',
    'public.skill_observations',
    'public.draft_autosaves'
  ]
  loop
    if has_table_privilege('anon', protected_table, 'select')
      or has_table_privilege('anon', protected_table, 'insert')
      or has_table_privilege('anon', protected_table, 'update')
      or has_table_privilege('anon', protected_table, 'delete')
      or has_table_privilege('authenticated', protected_table, 'select')
      or has_table_privilege('authenticated', protected_table, 'insert')
      or has_table_privilege('authenticated', protected_table, 'update')
      or has_table_privilege('authenticated', protected_table, 'delete')
    then
      raise exception '% remains reachable by a browser database role', protected_table;
    end if;

    if exists (
      select 1
      from pg_policies
      where schemaname = split_part(protected_table, '.', 1)
        and tablename = split_part(protected_table, '.', 2)
    ) then
      raise exception '% still has a client-era RLS policy', protected_table;
    end if;

    if not has_table_privilege('service_role', protected_table, 'select')
      or not has_table_privilege('service_role', protected_table, 'insert')
      or not has_table_privilege('service_role', protected_table, 'update')
      or not has_table_privilege('service_role', protected_table, 'delete')
    then
      raise exception 'service_role is missing required privileges on %', protected_table;
    end if;
  end loop;

  if to_regprocedure('public.lti_find_user_by_email(text)') is not null then
    raise exception 'obsolete lti_find_user_by_email RPC still exists';
  end if;
end
$$;
