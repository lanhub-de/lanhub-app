-- The head teacher works with lessons exactly like every other teacher: she
-- books, marks, moves and deletes only her own lessons, under the same rules
-- (a booking deleted within a day and before it starts, a mark changed within
-- 24 hours, past days entered by the school). She still sees every lesson to
-- oversee the teachers, and keeps programs, groups and the library; lesson
-- changes for other teachers stay with the owner and the managers.

drop policy lessons_delete on public.lessons;
create policy lessons_delete on public.lessons for delete using (
  public.has_role('owner', 'manager')
  or (teacher_id = auth.uid() and created_by = auth.uid() and status = 'scheduled'
      and starts_at > now() and created_at > now() - interval '24 hours')
);

drop policy lessons_update on public.lessons;
create policy lessons_update on public.lessons for update
  using (public.has_role('owner', 'manager') or teacher_id = auth.uid())
  with check (public.has_role('owner', 'manager') or teacher_id = auth.uid());

drop policy lessons_insert on public.lessons;
create policy lessons_insert on public.lessons for insert with check (
  public.has_role('owner', 'manager')
  or (public.has_role('teacher', 'head_teacher') and teacher_id = auth.uid()
      and (student_id is null
           or exists (select 1 from public.students s where s.id = lessons.student_id and s.teacher_id = auth.uid())
           or exists (select 1 from public.group_members gm join public.groups g on g.id = gm.group_id
                       where gm.student_id = lessons.student_id and g.teacher_id = auth.uid()))
      and (group_id is null
           or exists (select 1 from public.groups g where g.id = lessons.group_id and g.teacher_id = auth.uid())))
);

-- who was missing from a group lesson and its materials: the lesson's own teacher (or the owner)
drop policy lesson_absences_write on public.lesson_absences;
create policy lesson_absences_write on public.lesson_absences for all
  using (public.has_role('owner')
         or exists (select 1 from public.lessons l where l.id = lesson_absences.lesson_id and l.teacher_id = auth.uid()))
  with check (public.has_role('owner')
         or exists (select 1 from public.lessons l where l.id = lesson_absences.lesson_id and l.teacher_id = auth.uid()));

drop policy lesson_files_write on public.lesson_files;
create policy lesson_files_write on public.lesson_files for all
  using (exists (select 1 from public.lessons l where l.id = lesson_files.lesson_id
                  and (l.teacher_id = auth.uid() or public.has_role('owner'))))
  with check (exists (select 1 from public.lessons l where l.id = lesson_files.lesson_id
                  and (l.teacher_id = auth.uid() or public.has_role('owner'))));

-- the teacher rules in the lesson trigger and the move guard now cover her too
do $patch$
declare
  def text;
begin
  def := pg_get_functiondef('public.lessons_before_write'::regproc);
  if position('  if r = ''teacher'' then' in def) = 0 then
    raise exception 'lessons_before_write: anchor not found';
  end if;
  execute replace(def, '  if r = ''teacher'' then', '  if r in (''teacher'', ''head_teacher'') then');

  def := pg_get_functiondef('public.guard_lesson_move'::regproc);
  if position('public.has_role(''owner'', ''head_teacher'', ''manager'')' in def) = 0 then
    raise exception 'guard_lesson_move: anchor not found';
  end if;
  execute replace(def, 'public.has_role(''owner'', ''head_teacher'', ''manager'')', 'public.has_role(''owner'', ''manager'')');
end
$patch$;
