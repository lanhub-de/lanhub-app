-- "Not continuing" while paid lessons are still left: the student keeps them.
-- The school records the decision (reason, note) and she stays with her
-- teacher; when her package is used up she moves to "left" by herself, with no
-- one closing the package by hand. If the last lesson's mark is undone (the
-- package opens again), she comes back.

alter table public.students add column leaves_after_package boolean not null default false;

create function public.package_status_moves_student() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'finished' and old.status is distinct from 'finished' then
    update public.students s
       set status = 'left', left_at = now()
     where s.id = new.student_id and s.leaves_after_package and s.status = 'active'
       and not exists (select 1 from public.package_usage pu
                        where pu.student_id = s.id and pu.package_id <> new.id
                          and pu.status in ('active', 'expired') and pu.lessons_left > 0);
  elsif new.status = 'active' and old.status = 'finished' then
    update public.students s
       set status = 'active', left_at = null
     where s.id = new.student_id and s.leaves_after_package and s.status = 'left';
  end if;
  return null;
end $$;
revoke execute on function public.package_status_moves_student() from public, anon, authenticated;

create trigger packages_status_moves_student after update of status on public.packages
  for each row execute function public.package_status_moves_student();
