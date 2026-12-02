-- Structured tracking for promised donations.
-- Apply this migration in the Supabase SQL Editor before using the pledge form.

alter table public.donations
  add column if not exists pledge_contact_name text,
  add column if not exists pledged_amount numeric(14,2),
  add column if not exists expected_payment_date date,
  add column if not exists pledge_note text,
  add column if not exists pledged_at timestamptz,
  add column if not exists pledged_by uuid;

alter table public.donations
  drop constraint if exists donations_pledged_amount_positive_check;

alter table public.donations
  add constraint donations_pledged_amount_positive_check
  check (pledged_amount is null or pledged_amount > 0);

create index if not exists donations_expected_payment_date_idx
  on public.donations (expected_payment_date)
  where status = 'pledged';
