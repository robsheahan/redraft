-- Explicit, bounded syllabus identity for server-verified task outcomes.
--
-- NULL remains valid for legacy tasks and school-authored outcomes. Official
-- catalogue metadata is populated only by the permission-gated server adapter;
-- no descriptors or catalogue rows are copied into this migration.

alter table public.tasks
  add column if not exists syllabus_ref jsonb;

do $$ begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'tasks_syllabus_ref_shape_check'
      and conrelid = 'public.tasks'::regclass
  ) then
    alter table public.tasks
      add constraint tasks_syllabus_ref_shape_check
      check (
        syllabus_ref is null
        or (
          jsonb_typeof(syllabus_ref) = 'object'
          and length(syllabus_ref::text) <= 5000
          and syllabus_ref ->> 'schema_version' = '1'
          and syllabus_ref ->> 'provider' = 'nesa_nsw_curriculum_kontent'
          and syllabus_ref ->> 'system_id'
            ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
          and length(syllabus_ref ->> 'system_codename') between 1 and 200
          and (
            jsonb_typeof(syllabus_ref -> 'taxonomy_codename') = 'null'
            or length(syllabus_ref ->> 'taxonomy_codename') between 1 and 200
          )
          and length(syllabus_ref ->> 'title') between 1 and 200
          and (
            jsonb_typeof(syllabus_ref -> 'publication_year') = 'null'
            or (
              jsonb_typeof(syllabus_ref -> 'publication_year') = 'number'
              and syllabus_ref ->> 'publication_year' ~ '^[0-9]{4}$'
              and (syllabus_ref ->> 'publication_year')::integer between 1900 and 2200
            )
          )
          and jsonb_typeof(syllabus_ref -> 'official_status') = 'object'
          and length(syllabus_ref #>> '{official_status,name}') between 1 and 200
          and length(syllabus_ref #>> '{official_status,codename}') between 1 and 200
          and (
            jsonb_typeof(syllabus_ref #> '{official_status,year}') = 'null'
            or (
              jsonb_typeof(syllabus_ref #> '{official_status,year}') = 'number'
              and syllabus_ref #>> '{official_status,year}' ~ '^[0-9]{4}$'
              and (syllabus_ref #>> '{official_status,year}')::integer between 1900 and 2200
            )
          )
          and syllabus_ref ->> 'lifecycle' in (
            'current',
            'transition',
            'future',
            'in_development',
            'outgoing',
            'legacy_external',
            'unknown'
          )
          and syllabus_ref ->> 'source_url' ~ '^https://'
          and syllabus_ref ->> 'workflow_step' = 'published'
          and jsonb_typeof(syllabus_ref -> 'last_modified') = 'string'
          and jsonb_typeof(syllabus_ref -> 'fetched_at') = 'string'
        ) is true
      );
  end if;
end $$;

comment on column public.tasks.syllabus_ref is
  'Server-canonicalised official syllabus identity and lifecycle snapshot; NULL for unscoped/custom outcomes.';
