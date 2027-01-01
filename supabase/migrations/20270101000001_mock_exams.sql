-- Mock exams: a practice exam day (e.g. telc B1 on 23.01.2027) with its own
-- list of participants. They are not students with packages: managers sign
-- them up (seat held until a time, then paid), pairs and slots are set before
-- the day, and the teacher adds scores and the review after it.
--
-- Who sees what:
--   owner, managers      everything
--   head teacher         participants, pairs and results; no nicknames,
--                        emails or money (as elsewhere on the platform)
--   teacher              only the participants paired with her, without
--                        nickname, email or money; she fills in the results
--   nobody else          no sign-in for participants

create table public.mock_events (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 120),
  exam text not null check (char_length(exam) between 1 and 60),
  starts_at timestamptz not null,
  tz text not null default 'Europe/Berlin',
  capacity int not null default 20 check (capacity between 1 and 500),
  price numeric(10, 2) check (price >= 0),
  currency text not null default 'EUR',
  account text check (char_length(account) <= 60),
  signup_until date,
  refund_until date,
  writing_max int check (writing_max > 0),
  speaking_max int check (speaking_max > 0),
  notes text check (char_length(notes) <= 2000),
  active boolean not null default true,
  created_by uuid default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now()
);

create table public.mock_participants (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.mock_events(id) on delete cascade,
  full_name text not null check (char_length(full_name) between 1 and 200),
  -- hold: seat kept until hold_until without payment; paid; refunded:
  -- cancelled with the money returned; no_show: paid but did not come;
  -- dropped: the hold lapsed or she changed her mind before paying
  status text not null default 'hold' check (status in ('hold', 'paid', 'refunded', 'no_show', 'dropped')),
  hold_until timestamptz,
  exam text check (char_length(exam) <= 60),
  exam_date date,
  country text check (char_length(country) <= 80),
  -- before the day
  pair_no int check (pair_no between 1 and 200),
  slot_at timestamptz,
  teacher_id uuid references public.profiles(id),
  details_sent_at timestamptz,
  -- after the day
  came_writing boolean,
  came_speaking boolean,
  score_writing numeric(5, 1) check (score_writing >= 0),
  score_speaking numeric(5, 1) check (score_speaking >= 0),
  review_at timestamptz,
  review_done boolean not null default false,
  gaps text check (char_length(gaps) <= 2000),
  outcome text check (outcome in ('bought', 'thinking', 'no')),
  outcome_note text check (char_length(outcome_note) <= 500),
  consent boolean,
  created_by uuid default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index mock_participants_event on public.mock_participants (event_id);
create index mock_participants_teacher on public.mock_participants (teacher_id);

-- contact details and notes: owner and managers only
create table public.mock_participant_contacts (
  participant_id uuid primary key references public.mock_participants(id) on delete cascade,
  instagram text check (char_length(instagram) <= 100),
  account text check (char_length(account) <= 60),
  email text check (char_length(email) <= 200),
  source text check (source in ('comment', 'direct', 'stories', 'plan_funnel', 'ads', 'student', 'other')),
  kommo_lead text check (char_length(kommo_lead) <= 40),
  notes text check (char_length(notes) <= 2000)
);

-- money: owner and managers only
create table public.mock_participant_money (
  participant_id uuid primary key references public.mock_participants(id) on delete cascade,
  amount numeric(10, 2) check (amount >= 0),
  currency text not null default 'EUR',
  paid_at date,
  method text check (char_length(method) <= 60),
  refund_amount numeric(10, 2) check (refund_amount >= 0),
  refunded_at date,
  recorded_by uuid default auth.uid() references public.profiles(id),
  updated_at timestamptz not null default now()
);

alter table public.mock_events enable row level security;
alter table public.mock_participants enable row level security;
alter table public.mock_participant_contacts enable row level security;
alter table public.mock_participant_money enable row level security;

-- a teacher paired with someone in the event (security definer: no policy loop)
create or replace function public.teaches_in_mock(eid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.mock_participants p where p.event_id = eid and p.teacher_id = auth.uid())
$$;

create policy mock_events_read on public.mock_events for select using (
  public.has_role('owner', 'head_teacher', 'manager') or public.teaches_in_mock(id)
);
create policy mock_events_write on public.mock_events for insert with check (public.has_role('owner', 'manager'));
create policy mock_events_update on public.mock_events for update
  using (public.has_role('owner', 'manager')) with check (public.has_role('owner', 'manager'));
create policy mock_events_delete on public.mock_events for delete using (public.has_role('owner'));

create policy mock_participants_read on public.mock_participants for select using (
  public.has_role('owner', 'head_teacher', 'manager') or teacher_id = auth.uid()
);
create policy mock_participants_add on public.mock_participants for insert with check (public.has_role('owner', 'manager'));
create policy mock_participants_update on public.mock_participants for update
  using (public.has_role('owner', 'head_teacher', 'manager') or teacher_id = auth.uid())
  with check (public.has_role('owner', 'head_teacher', 'manager') or teacher_id = auth.uid());
create policy mock_participants_delete on public.mock_participants for delete using (public.has_role('owner', 'manager'));

create policy mock_contacts_school on public.mock_participant_contacts for all
  using (public.has_role('owner', 'manager')) with check (public.has_role('owner', 'manager'));
create policy mock_money_school on public.mock_participant_money for all
  using (public.has_role('owner', 'manager')) with check (public.has_role('owner', 'manager'));

revoke all on public.mock_events, public.mock_participants, public.mock_participant_contacts, public.mock_participant_money from anon;
grant select, insert, update, delete on public.mock_events, public.mock_participants,
  public.mock_participant_contacts, public.mock_participant_money to authenticated;

-- Who may change what on a participant:
--   a teacher only the results (attendance, scores, review, gaps, outcome, consent);
--   the head teacher also pairs and slots, but not the sign-up itself or the status;
--   after the event's refund date only the owner can mark a refund.
create or replace function public.mock_participants_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  ev public.mock_events;
begin
  new.updated_at := now();
  if auth.uid() is null then return new; end if;  -- the database itself (migrations, SQL)

  if not public.has_role('owner', 'head_teacher', 'manager') then
    if (new.event_id, new.full_name, new.status, new.hold_until, new.exam, new.exam_date, new.country,
        new.pair_no, new.slot_at, new.teacher_id, new.details_sent_at, new.created_by, new.created_at)
       is distinct from
       (old.event_id, old.full_name, old.status, old.hold_until, old.exam, old.exam_date, old.country,
        old.pair_no, old.slot_at, old.teacher_id, old.details_sent_at, old.created_by, old.created_at) then
      raise exception 'A teacher fills in only the results';
    end if;
  elsif public.has_role('head_teacher') and not public.has_role('owner', 'manager') then
    if (new.event_id, new.full_name, new.status, new.hold_until) is distinct from
       (old.event_id, old.full_name, old.status, old.hold_until) then
      raise exception 'Sign-up and status are changed by the managers';
    end if;
  end if;

  if new.status = 'refunded' and old.status is distinct from 'refunded' and not public.has_role('owner') then
    select * into ev from public.mock_events where id = new.event_id;
    if ev.refund_until is not null and (now() at time zone ev.tz)::date > ev.refund_until then
      raise exception 'Refunds end on % (only the owner can still mark one)', to_char(ev.refund_until, 'DD.MM.YYYY');
    end if;
  end if;
  return new;
end $$;

create trigger mock_participants_guard before update on public.mock_participants
for each row execute function public.mock_participants_guard();
