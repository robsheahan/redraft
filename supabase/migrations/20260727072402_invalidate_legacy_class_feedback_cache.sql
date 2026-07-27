-- Class-feedback summaries created before task versioning have no trustworthy
-- version boundary. Clear only those derived caches so teachers regenerate
-- them against the current task content. School synthesis is also derived from
-- class-feedback caches, so invalidate it when any legacy task cache is reset.
--
-- Student work, authored task content and teacher guidance are untouched.

with invalidated_task_cache as (
  update public.tasks
  set
    class_feedback = null,
    class_feedback_count = null,
    class_feedback_generated_at = null,
    class_feedback_task_version = null
  where class_feedback is not null
    and class_feedback_task_version is null
  returning id
)
update public.schools
set
  insights_cache = null,
  insights_cache_task_count = null,
  insights_cache_generated_at = null
where exists (select 1 from invalidated_task_cache);
