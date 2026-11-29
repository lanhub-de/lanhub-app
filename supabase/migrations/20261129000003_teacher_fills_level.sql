-- A teacher can fill in the level of her own student when the school has not
-- set one yet. Only an empty level: the level decides her rate (A1-A2 or B1+),
-- so changing an existing one stays with the school.

create function public.teacher_set_level(sid uuid, lvl text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v text := nullif(trim(lvl), '');
begin
  if v is null or length(v) > 20 then
    raise exception 'Вкажи рівень, напр. A2 або B1 / Enter a level, e.g. A2 or B1' using errcode = 'P0001';
  end if;
  update public.students
     set level = v
   where id = sid
     and teacher_id = auth.uid()
     and nullif(trim(coalesce(level, '')), '') is null;
  if not found then
    raise exception 'Рівень уже вказаний або це не твій студент / Level already set or not your student' using errcode = 'P0001';
  end if;
end $$;

revoke execute on function public.teacher_set_level(uuid, text) from public, anon;
grant execute on function public.teacher_set_level(uuid, text) to authenticated;
