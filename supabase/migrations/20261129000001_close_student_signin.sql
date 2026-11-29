-- Student accounts are not open yet. Signing in with the email on a student
-- card used to create a student account by itself (20261108000001); now that
-- only happens once the owner opens student sign-in (school setting
-- 'student_signin' = true). Staff invites work as before.

create table public.school_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.school_settings enable row level security;
create policy school_settings_owner on public.school_settings for all
  using (public.has_role('owner')) with check (public.has_role('owner'));
grant select, insert, update, delete on public.school_settings to authenticated;

create function public.student_signin_open() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select value = 'true'::jsonb from public.school_settings where key = 'student_signin'), false)
$$;
revoke execute on function public.student_signin_open() from public, anon;

create or replace function public.link_student(uid uuid, user_email text) returns void
language plpgsql security definer set search_path = public as $$
declare
  card public.students;
  existing public.app_role;
begin
  if user_email is null or not public.student_signin_open() then return; end if;
  select role into existing from public.profiles where id = uid;
  if existing is not null and existing <> 'student' then return; end if;
  if exists (select 1 from public.students where profile_id = uid) then return; end if;
  select * into card from public.students
   where lower(email) = lower(user_email) and profile_id is null and status <> 'left'
   order by created_at limit 1;
  if card.id is null then return; end if;
  if existing is null then
    insert into public.profiles (id, full_name, email, role, locale)
    values (uid, card.full_name, lower(user_email), 'student', card.locale);
  end if;
  update public.students set profile_id = uid where id = card.id;
end $$;
