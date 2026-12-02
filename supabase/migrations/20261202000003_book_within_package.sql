-- Lessons are planned only within a package. A new booked individual lesson
-- needs room in the student's packages: the lessons left there (also in a
-- package past its month), minus the lessons already booked and not marked
-- yet. A pair lesson needs room in the pair's shared package the same way.
-- Trials and diagnostics (booked by the school), group lessons, lessons
-- entered after the fact (already marked) and moves of a booked lesson are
-- not affected. Maintenance from the database itself (no signed-in user) is
-- not checked.

create function public.student_booking_room(p_student uuid, p_except uuid default null)
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce((select sum(p.lessons_total - public.package_units_used(p.id))
                     from public.packages p
                    where p.student_id = p_student and p.status = 'active' and p.group_id is null), 0)
       - coalesce((select sum(public.lesson_units(l.duration_min))
                     from public.lessons l
                    where l.student_id = p_student and l.kind = 'individual' and l.status = 'scheduled'
                      and l.starts_at > now() - interval '30 days'
                      and (p_except is null or l.id <> p_except)), 0)
$$;
revoke execute on function public.student_booking_room(uuid, uuid) from public, anon, authenticated;

create function public.pair_booking_room(p_group uuid, p_except uuid default null)
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce((select sum(p.lessons_total - public.package_units_used(p.id))
                     from public.packages p
                    where p.group_id = p_group and p.status = 'active'), 0)
       - coalesce((select sum(public.lesson_units(l.duration_min))
                     from public.lessons l
                    where l.group_id = p_group and l.kind = 'pair' and l.status = 'scheduled'
                      and l.starts_at > now() - interval '30 days'
                      and (p_except is null or l.id <> p_except)), 0)
$$;
revoke execute on function public.pair_booking_room(uuid, uuid) from public, anon, authenticated;

-- for the booking form: how many lessons can still be booked, for the students
-- the caller works with
create function public.booking_room(p_students uuid[])
returns table (student_id uuid, room numeric)
language sql stable security definer set search_path = public as $$
  select s.id, trim_scale(public.student_booking_room(s.id))
    from public.students s
   where s.id = any (p_students)
     and (public.has_role('owner', 'manager', 'head_teacher') or s.teacher_id = auth.uid())
$$;
revoke execute on function public.booking_room(uuid[]) from public, anon;
grant execute on function public.booking_room(uuid[]) to authenticated;

do $patch$
declare
  def text := pg_get_functiondef('public.lessons_before_write'::regproc);
  a1 text := '  paid boolean;
begin';
  a2 text := '  -- nobody marks a lesson held (or missed) before it starts: it would count';
begin
  if position(a1 in def) = 0 or position(a2 in def) = 0 then
    raise exception 'lessons_before_write: anchor not found';
  end if;
  def := replace(def, a1, '  paid boolean;
  room numeric;
begin');
  def := replace(def, a2, '  -- lessons are planned only within a package (individual and pair lessons)
  if tg_op = ''INSERT'' and new.status = ''scheduled'' and auth.uid() is not null then
    if new.kind = ''individual'' and new.student_id is not null then
      room := public.student_booking_room(new.student_id, new.id);
    elsif new.kind = ''pair'' and new.group_id is not null then
      room := public.pair_booking_room(new.group_id, new.id);
    end if;
    if room is not null and room < public.lesson_units(new.duration_min) - 0.001 then
      raise exception ''Без пакета заняття не плануються: у пакеті немає місця для цього заняття (усі заняття пакета вже пройдені або заплановані). Спершу школа вносить новий пакет / Lessons are planned only within a package: no room left for this one'' using errcode = ''P0001'';
    end if;
  end if;

' || a2);
  execute def;
end
$patch$;
