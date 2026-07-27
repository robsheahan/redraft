-- Feedback-authoring controls and immutable submission context.
--
-- Teachers may edit a task after students begin. task_version records those
-- material edits; submissions.task_context captures the exact question,
-- outcomes, criteria and private guidance used for that submission.
--
-- feedback_guidance replaces the ambiguous notes text with a structured,
-- scoped and versioned object. The legacy notes column is retained during the
-- transition so an older deployment can still read existing tasks.

alter table public.tasks
  add column if not exists feedback_guidance jsonb
  not null default '{"version":1,"items":[]}'::jsonb;

alter table public.tasks
  add column if not exists task_version integer not null default 1;

alter table public.tasks
  add column if not exists class_feedback_task_version integer;

alter table public.tasks
  add column if not exists criteria_generation jsonb;

alter table public.tasks
  add column if not exists criteria_generation_meta jsonb;

alter table public.submissions
  add column if not exists task_context jsonb;

alter table public.submissions
  add column if not exists feedback_trace jsonb;

do $$ begin
  if to_regclass('public.draft_autosaves') is not null then
    alter table public.draft_autosaves
      add column if not exists task_version integer not null default 1;
  end if;
end $$;

do $$ begin
  if to_regclass('public.task_activities') is not null then
    alter table public.task_activities
      add column if not exists task_version integer not null default 1;
  end if;
end $$;

do $$ begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'tasks_feedback_guidance_object_check'
      and conrelid = 'public.tasks'::regclass
  ) then
    alter table public.tasks
      add constraint tasks_feedback_guidance_object_check
      check (jsonb_typeof(feedback_guidance) = 'object');
  end if;
end $$;

do $$ begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'tasks_class_feedback_task_version_positive_check'
      and conrelid = 'public.tasks'::regclass
  ) then
    alter table public.tasks
      add constraint tasks_class_feedback_task_version_positive_check
      check (class_feedback_task_version is null or class_feedback_task_version >= 1);
  end if;
end $$;

do $$ begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'tasks_criteria_generation_object_check'
      and conrelid = 'public.tasks'::regclass
  ) then
    alter table public.tasks
      add constraint tasks_criteria_generation_object_check
      check (criteria_generation is null or jsonb_typeof(criteria_generation) = 'object');
  end if;
end $$;

do $$ begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'tasks_criteria_generation_meta_object_check'
      and conrelid = 'public.tasks'::regclass
  ) then
    alter table public.tasks
      add constraint tasks_criteria_generation_meta_object_check
      check (criteria_generation_meta is null or jsonb_typeof(criteria_generation_meta) = 'object');
  end if;
end $$;

do $$ begin
  if to_regclass('public.task_activities') is not null and not exists (
    select 1 from pg_constraint
    where conname = 'task_activities_task_version_positive_check'
      and conrelid = to_regclass('public.task_activities')
  ) then
    alter table public.task_activities
      add constraint task_activities_task_version_positive_check
      check (task_version >= 1);
  end if;
end $$;

do $$ begin
  if to_regclass('public.draft_autosaves') is not null and not exists (
    select 1 from pg_constraint
    where conname = 'draft_autosaves_task_version_positive_check'
      and conrelid = to_regclass('public.draft_autosaves')
  ) then
    alter table public.draft_autosaves
      add constraint draft_autosaves_task_version_positive_check
      check (task_version >= 1);
  end if;
end $$;

do $$ begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'tasks_task_version_positive_check'
      and conrelid = 'public.tasks'::regclass
  ) then
    alter table public.tasks
      add constraint tasks_task_version_positive_check
      check (task_version >= 1);
  end if;
end $$;

-- New writers always store a versioned snapshot with a lower-case SHA-256
-- content hash. Existing submissions remain SQL NULL and are deliberately
-- valid: the migration must not invent historical context that was never
-- captured. `is true` makes a missing JSON key fail instead of letting SQL's
-- three-valued CHECK semantics accept an unknown result.
alter table public.submissions
  drop constraint if exists submissions_task_context_object_check;

alter table public.submissions
  add constraint submissions_task_context_object_check
  check (
    task_context is null
    or (
      jsonb_typeof(task_context) = 'object'
      and jsonb_typeof(task_context -> 'schema_version') = 'number'
      and task_context ->> 'schema_version' = '1'
      and jsonb_typeof(task_context -> 'task_version') = 'number'
      and task_context ->> 'task_version' ~ '^[1-9][0-9]*$'
      and jsonb_typeof(task_context -> 'captured_at') = 'string'
      and jsonb_typeof(task_context -> 'context_hash') = 'string'
      and task_context ->> 'context_hash' ~ '^[0-9a-f]{64}$'
    ) is true
  );

-- feedback_trace has one of four writer-compatible shapes:
--   * written feedback: a direct trace envelope;
--   * multi-question feedback: a versioned questions[] wrapper;
--   * single-question maths: a versioned trace wrapper; or
--   * multipart maths: a versioned parts[] wrapper.
-- Wrapper task versions must agree with the frozen task context. A trace is
-- never valid without that context, while legacy and own-task rows keep NULL.
alter table public.submissions
  drop constraint if exists submissions_feedback_trace_object_check;

alter table public.submissions
  add constraint submissions_feedback_trace_object_check
  check (
    feedback_trace is null
    or (
      task_context is not null
      and jsonb_typeof(feedback_trace) = 'object'
      and jsonb_typeof(feedback_trace -> 'schema_version') = 'number'
      and feedback_trace ->> 'schema_version' = '1'
      and (
        (
          not (feedback_trace ? 'kind')
          and jsonb_typeof(feedback_trace -> 'generated_at') = 'string'
          and feedback_trace ? 'guidance_hash'
          and (
            feedback_trace -> 'guidance_hash' = 'null'::jsonb
            or (
              jsonb_typeof(feedback_trace -> 'guidance_hash') = 'string'
              and feedback_trace ->> 'guidance_hash' ~ '^[0-9a-f]{64}$'
            )
          )
          and jsonb_typeof(feedback_trace -> 'guidance_references') = 'array'
          and jsonb_typeof(feedback_trace -> 'outcome_references') = 'array'
          and feedback_trace ? 'result'
          and (
            feedback_trace -> 'result' = 'null'::jsonb
            or jsonb_typeof(feedback_trace -> 'result') = 'object'
          )
        )
        or (
          jsonb_typeof(feedback_trace -> 'kind') = 'string'
          and feedback_trace ->> 'kind' in (
            'multi_question',
            'maths',
            'maths_multipart'
          )
          and jsonb_typeof(feedback_trace -> 'task_version') = 'number'
          and feedback_trace ->> 'task_version' ~ '^[1-9][0-9]*$'
          and feedback_trace ->> 'task_version' = task_context ->> 'task_version'
          and (
            (
              feedback_trace ->> 'kind' = 'multi_question'
              and jsonb_typeof(feedback_trace -> 'questions') = 'array'
            )
            or (
              feedback_trace ->> 'kind' = 'maths'
              and jsonb_typeof(feedback_trace -> 'trace') = 'object'
            )
            or (
              feedback_trace ->> 'kind' = 'maths_multipart'
              and jsonb_typeof(feedback_trace -> 'parts') = 'array'
            )
          )
        )
      )
    ) is true
  );

-- Submission context is append-once. A legacy NULL may be populated exactly
-- once, including feedback_trace in a later update, but a captured value cannot
-- be replaced or cleared. The column-scoped trigger does not run for grading or
-- any other unrelated submission update.
create or replace function public.prevent_submission_context_mutation()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if old.task_context is not null
    and new.task_context is distinct from old.task_context
  then
    raise exception using
      errcode = '23514',
      message = 'submissions.task_context is immutable once recorded',
      constraint = 'submissions_task_context_immutable';
  end if;

  if old.feedback_trace is not null
    and new.feedback_trace is distinct from old.feedback_trace
  then
    raise exception using
      errcode = '23514',
      message = 'submissions.feedback_trace is immutable once recorded',
      constraint = 'submissions_feedback_trace_immutable';
  end if;

  return new;
end;
$$;

revoke execute on function public.prevent_submission_context_mutation()
  from public, anon, authenticated;

drop trigger if exists submissions_context_immutable
  on public.submissions;

create trigger submissions_context_immutable
before update of task_context, feedback_trace
on public.submissions
for each row
execute function public.prevent_submission_context_mutation();

-- Preserve up to 2,000 characters of legacy intent as bounded task-wide private
-- anchors. Legacy notes may contain welfare, adjustment or other sensitive
-- context, so they must never be migrated into student-mentionable guidance.
-- The left(..., 2000) cap also keeps the fourth 600-character chunk to at most
-- 200 characters.
update public.tasks as task
set feedback_guidance = jsonb_build_object(
  'version', 1,
  'items', (
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'id', case when chunk_index = 0
            then 'legacy-note'
            else 'legacy-note-' || (chunk_index + 1)::text
          end,
          'kind', 'private_anchor',
          'scope', jsonb_build_object('kind', 'task'),
          'text', trim(substring(
            left(trim(task.notes), 2000)
            from (chunk_index * 600) + 1 for 600
          ))
        )
        order by chunk_index
      ),
      '[]'::jsonb
    )
    from generate_series(0, 3) as chunk_index
    where trim(substring(
      left(trim(task.notes), 2000)
      from (chunk_index * 600) + 1 for 600
    )) <> ''
  )
)
where notes is not null
  and trim(notes) <> ''
  and (
    feedback_guidance is null
    or feedback_guidance = '{"version":1,"items":[]}'::jsonb
  );
