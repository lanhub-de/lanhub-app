-- A teacher can change a lesson's mark (held, no-show, cancelled in time,
-- force majeure) within 24 hours after she set it; later only the school
-- changes it. The 24 hours run from the mark, not from the lesson: a lesson
-- marked a day late can still be corrected right after marking.
-- A lesson entered with a mark already set now also gets its marked_at.

do $patch$
declare
  def text := pg_get_functiondef('public.lessons_before_write'::regproc);
  anchor text := '    -- a late cancellation only exists inside the teacher''s cancellation window';
begin
  if position(anchor in def) = 0
     or position('    new.marked_at := now();
  end if;' in def) = 0 then
    raise exception 'lessons_before_write: anchor not found';
  end if;
  def := replace(def, anchor,
'    -- a mark can be changed by the teacher within 24 hours after it was set;
    -- later only the school changes it
    if tg_op = ''UPDATE'' and new.status is distinct from old.status
       and old.status not in (''scheduled'', ''rescheduled'')
       and coalesce(old.marked_at, old.created_at) < now() - interval ''24 hours'' then
      raise exception ''Позначку можна змінити протягом 24 годин після неї. Тепер її змінює школа / A mark can be changed within 24 hours; now ask the school'' using errcode = ''P0001'';
    end if;
' || anchor);

  def := replace(def,
'  if tg_op = ''UPDATE'' and new.status is distinct from old.status then
    new.marked_at := now();
  end if;',
'  if tg_op = ''UPDATE'' and new.status is distinct from old.status then
    new.marked_at := now();
  elsif tg_op = ''INSERT'' and new.status <> ''scheduled'' then
    new.marked_at := now();
  end if;');
  execute def;
end
$patch$;
