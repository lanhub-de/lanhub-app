-- A short notice from the school to the teachers' cabinets ("December: add some
-- New Year atmosphere, the covers are in the library"). It can point to a
-- library folder; then it shows only once that folder has files in it. Each
-- teacher can hide it for herself; the owner sees who did.

create table public.staff_notices (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) <= 120),
  body text not null check (char_length(body) <= 1000),
  folder_id uuid references public.library_folders (id) on delete set null,
  for_roles public.app_role[] not null default '{teacher,head_teacher}',
  ends_on date,
  created_by uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.staff_notices enable row level security;
create policy staff_notices_read on public.staff_notices for select
  using (public.has_role(variadic for_roles) or public.has_role('owner'));
create policy staff_notices_owner on public.staff_notices for all
  using (public.has_role('owner')) with check (public.has_role('owner'));
grant select, insert, update, delete on public.staff_notices to authenticated;
revoke all on public.staff_notices from anon;

create table public.staff_notice_reads (
  notice_id uuid not null references public.staff_notices (id) on delete cascade,
  profile_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  read_at timestamptz not null default now(),
  primary key (notice_id, profile_id)
);
alter table public.staff_notice_reads enable row level security;
create policy staff_notice_reads_own on public.staff_notice_reads for select
  using (profile_id = auth.uid() or public.has_role('owner'));
create policy staff_notice_reads_insert on public.staff_notice_reads for insert
  with check (profile_id = auth.uid());
grant select, insert on public.staff_notice_reads to authenticated;
revoke all on public.staff_notice_reads from anon;
