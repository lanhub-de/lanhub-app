-- A cancelled or rescheduled lesson never counts, however close to the start
-- it was called off: it takes no lesson from the student's package and adds
-- nothing to the teacher's pay (owner's rule, Nov 29, 2026). A late
-- cancellation used to take a lesson from the package; now only a lesson held
-- or a no-show does.

create or replace function public.is_counted(s public.lesson_status) returns boolean
language sql immutable set search_path = public as $$
  select s in ('done', 'no_show')
$$;
