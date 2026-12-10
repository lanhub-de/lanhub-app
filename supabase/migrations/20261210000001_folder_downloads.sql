-- A library folder the school marks "downloadable": teachers can save its PDFs
-- as files (New Year covers and pages to put into Goodnotes notes). Everything
-- else in the library stays view-only. Only the owner switches it.

alter table public.library_folders add column downloadable boolean not null default false;

create function public.library_folders_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.downloadable is distinct from old.downloadable
     and auth.uid() is not null and not public.has_role('owner') then
    raise exception 'Only the owner decides which folders can be downloaded' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke execute on function public.library_folders_guard() from public, anon, authenticated;

create trigger library_folders_guard before update of downloadable on public.library_folders
  for each row execute function public.library_folders_guard();
