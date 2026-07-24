-- Keep role reads on the service-role-controlled source of truth.
--
-- The original RPC migration temporarily fell back to raw_user_meta_data.role
-- during the app_metadata rollout. The backfill is complete; retaining that
-- fallback lets a user-written metadata value influence staff/student scoping.

create or replace function public.get_user_info(ids uuid[])
returns table (
  id uuid,
  email text,
  display_name text,
  role text,
  graduation_year text
)
language sql
security definer
set search_path = ''
stable
as $$
  select
    u.id,
    u.email::text,
    coalesce(
      u.raw_user_meta_data->>'display_name',
      u.raw_user_meta_data->>'full_name',
      u.raw_user_meta_data->>'name'
    ),
    u.raw_app_meta_data->>'role',
    u.raw_user_meta_data->>'graduation_year'
  from auth.users u
  where u.id = any(ids);
$$;

revoke all on function public.get_user_info(uuid[]) from public;
revoke all on function public.get_user_info(uuid[]) from anon;
revoke all on function public.get_user_info(uuid[]) from authenticated;
grant execute on function public.get_user_info(uuid[]) to service_role;

create or replace function public.get_users_by_email_domain(domains text[])
returns table (
  id uuid,
  email text,
  role text
)
language sql
security definer
set search_path = ''
stable
as $$
  select
    u.id,
    u.email::text,
    u.raw_app_meta_data->>'role'
  from auth.users u
  where lower(split_part(u.email::text, '@', 2)) = any(domains);
$$;

revoke all on function public.get_users_by_email_domain(text[]) from public;
revoke all on function public.get_users_by_email_domain(text[]) from anon;
revoke all on function public.get_users_by_email_domain(text[]) from authenticated;
grant execute on function public.get_users_by_email_domain(text[]) to service_role;
