-- Speaking club: people come without being members of a group, so the teacher
-- says how many came when she marks the club held. A club lesson cannot be
-- marked held without that number.

alter table public.lessons add column attendance int
  check (attendance is null or (attendance >= 0 and attendance <= 200));
grant update (attendance) on public.lessons to authenticated;

create function public.lessons_club_attendance() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.kind = 'club' and new.status = 'done' and new.attendance is null
     and (tg_op = 'INSERT' or old.status is distinct from 'done') then
    raise exception 'Вкажи, скільки людей прийшло / Enter how many people came' using errcode = 'P0001';
  end if;
  return new;
end $$;

-- named so it fires after lessons_before_write, which sets the kind of a group lesson
create trigger lessons_zz_club_attendance before insert or update on public.lessons
  for each row execute function public.lessons_club_attendance();
