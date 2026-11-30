-- A pair (two students learning together) buys one shared package: it is kept
-- on one of them (the card it was added on) and marked with the pair. The pair's
-- held lessons take their hours from it like an individual lesson does from a
-- personal package, oldest package first, also past its month.

alter table public.packages add column group_id uuid references public.groups(id) on delete set null;

create or replace view public.package_usage with (security_invoker = true) as
with used as (
  select p.*, (select coalesce(sum(public.lesson_units(l.duration_min)), 0) from public.lessons l
                where l.package_id = p.id and public.is_counted(l.status)) as lessons_used
    from public.packages p
)
select u.id as package_id, u.student_id, u.lessons_total, trim_scale(u.lessons_used) as lessons_used,
       trim_scale(u.lessons_total - u.lessons_used) as lessons_left,
       u.first_lesson_at,
       u.first_lesson_at + make_interval(months => u.validity_months, days => u.extra_days) as valid_until,
       case
         when u.status = 'active'
          and u.first_lesson_at + make_interval(months => u.validity_months, days => u.extra_days) < now()
           then 'expired'
         else u.status
       end as status,
       u.paid_lessons,
       u.created_at,
       u.group_id
  from used u;

do $patch$
declare
  def text := pg_get_functiondef('public.lessons_before_write'::regproc);
  anchor text := '     limit 1;
  end if;

  return new;';
begin
  if position(anchor in def) = 0 then
    raise exception 'lessons_before_write: anchor not found';
  end if;
  execute replace(def, anchor,
'     limit 1;
  end if;

  -- a held pair lesson takes its hours from the pair''s shared package
  if public.is_counted(new.status) and new.group_id is not null and new.package_id is null
     and new.kind = ''pair'' then
    select p.id into new.package_id
      from public.packages p
     where p.group_id = new.group_id
       and p.status = ''active''
       and public.package_units_used(p.id, new.id) < p.lessons_total
     order by p.first_lesson_at nulls last, p.created_at
     limit 1;
  end if;

  return new;');
end
$patch$;
