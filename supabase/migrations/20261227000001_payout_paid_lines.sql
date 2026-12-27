-- Money already paid out for a month ("Виплачено 25.12", a negative line) is a
-- payment, not a lower cost. Such lines get kind 'paid': the month's total
-- still means "left to pay", while the new columns say what the teacher earned
-- in the month and what she has already been paid. The finance page counts the
-- teachers' cost from "earned".

alter table public.payout_adjustments
  add column kind text not null default 'adjustment' check (kind in ('adjustment', 'paid'));

-- the lines recorded for the payout of 25.12.2026
update public.payout_adjustments set kind = 'paid' where description like 'Виплачено %' and amount < 0;

-- a paid line is always minus the money paid
alter table public.payout_adjustments
  add constraint payout_adjustments_paid_negative check (kind <> 'paid' or amount < 0);

create or replace view public.monthly_payouts with (security_invoker = true) as
with lines as (
  select teacher_id, month, amount, currency, 1 as lessons, false as paid from public.lesson_pay
  union all
  select teacher_id, month, amount, currency, 0, kind = 'paid' from public.payout_adjustments
)
select l.teacher_id, pr.full_name as teacher_name, l.month, l.currency,
       sum(l.lessons)::int as lessons_count,
       sum(l.amount) as total,
       coalesce(rv.status, 'draft') as review_status,
       coalesce(sum(l.amount) filter (where not l.paid), 0) as earned,
       coalesce(-sum(l.amount) filter (where l.paid), 0) as paid_out
  from lines l
  join public.profiles pr on pr.id = l.teacher_id
  left join public.payout_reviews rv on rv.teacher_id = l.teacher_id and rv.month = l.month
 group by l.teacher_id, pr.full_name, l.month, l.currency, rv.status;
