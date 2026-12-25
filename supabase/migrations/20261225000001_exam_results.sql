-- Exam results: a teacher uploads a student's certificate (a PDF or a photo)
-- with the exam, level, result and date, also for a student who has already
-- left. The school (owner, managers, head teacher) sees all of them, a teacher
-- the results of the students she teaches or taught. Students never see them.
--
-- File path: results/<student id>/<random id>.<ext>

create table public.student_results (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  exam text not null check (char_length(exam) between 1 and 120),
  level text check (level in ('A1', 'A2', 'B1', 'B2', 'C1', 'C2')),
  outcome text not null default 'passed' check (outcome in ('passed', 'partial', 'failed')),
  score text check (char_length(score) <= 120),
  exam_date date,
  note text check (char_length(note) <= 1000),
  file_path text not null unique,
  file_name text,
  file_type text,
  uploaded_by uuid not null default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now()
);

create index student_results_student on public.student_results (student_id);

alter table public.student_results enable row level security;

create policy student_results_read on public.student_results for select using (
  public.has_role('owner', 'head_teacher', 'manager')
  or (public.has_role('teacher') and public.teaches_student(student_id))
);

create policy student_results_add on public.student_results for insert with check (
  uploaded_by = auth.uid()
  and file_path like student_id::text || '/%'
  and (public.has_role('owner', 'head_teacher', 'manager')
       or (public.has_role('teacher') and public.teaches_student(student_id)))
);

-- a mistake is fixed by deleting and uploading again: by whoever uploaded it, or the owner
create policy student_results_remove on public.student_results for delete using (
  uploaded_by = auth.uid() or public.has_role('owner')
);

revoke all on public.student_results from anon;
grant select, insert, delete on public.student_results to authenticated;

insert into storage.buckets (id, name, public, file_size_limit)
values ('results', 'results', false, 20971520)  -- 20 MB per file
on conflict (id) do nothing;

create policy results_files_read on storage.objects for select to authenticated
using (
  bucket_id = 'results'
  and (public.has_role('owner', 'head_teacher', 'manager')
       or (public.has_role('teacher') and public.teaches_student(public.try_uuid((storage.foldername(name))[1]))))
);

create policy results_files_upload on storage.objects for insert to authenticated
with check (
  bucket_id = 'results'
  and (public.has_role('owner', 'head_teacher', 'manager')
       or (public.has_role('teacher') and public.teaches_student(public.try_uuid((storage.foldername(name))[1]))))
);

-- the file goes before its row: whoever may delete the row may delete the file
create policy results_files_delete on storage.objects for delete to authenticated
using (
  bucket_id = 'results'
  and (public.has_role('owner')
       or exists (select 1 from public.student_results r
                   where r.file_path = storage.objects.name and r.uploaded_by = auth.uid()))
);
