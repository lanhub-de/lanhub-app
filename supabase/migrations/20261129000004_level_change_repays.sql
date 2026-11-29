-- When a student's level is set or changed, her lessons in months not yet paid
-- out take the new band, so their pay is worked out again (a lesson held
-- before the level was filled in no longer stays at 0).

create function public.students_level_changed() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.level is distinct from old.level then
    update public.lessons l
       set band = public.level_to_band(new.level)
     where l.student_id = new.id
       and not exists (select 1 from public.payout_reviews pr
                        where pr.teacher_id = l.teacher_id
                          and pr.month = date_trunc('month', l.starts_at)::date
                          and pr.status = 'paid');
  end if;
  return null;
end $$;

revoke execute on function public.students_level_changed() from public, anon, authenticated;

create trigger students_level_changed after update of level on public.students
  for each row execute function public.students_level_changed();
