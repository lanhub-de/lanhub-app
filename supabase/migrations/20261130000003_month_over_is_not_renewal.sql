-- A package whose month ran out with lessons still left is not "not renewed":
-- the lessons still count, and renewing is asked after the second-to-last
-- lesson. Only a student whose packages are used up (none active, none past
-- its month with lessons left) is among those who did not renew.
create or replace view public.students_not_renewed with (security_invoker = true) as
select s.id as student_id, s.full_name, s.level, s.teacher_id, max(pu.valid_until) as last_valid_until
  from public.students s
  join public.package_usage pu on pu.student_id = s.id
 where s.status = 'active'
 group by s.id
having bool_and(pu.status <> 'active' and not (pu.status = 'expired' and pu.lessons_left > 0));
