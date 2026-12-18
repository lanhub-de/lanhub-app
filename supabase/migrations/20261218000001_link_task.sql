-- A manager task "send the link for tomorrow's level check": marked done once sent.
alter table public.manager_marks drop constraint manager_marks_kind_check;
alter table public.manager_marks add constraint manager_marks_kind_check
  check (kind = any (array['last', 'feedback', 'payment', 'renewal', 'diagnostic', 'nopackage', 'link']));
