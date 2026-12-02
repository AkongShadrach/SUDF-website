-- Link a support-form enquiry to its associated donation when the supporter
-- chooses to make a financial contribution.
alter table public.support_enquiries
  add column if not exists donation_id uuid references public.donations(id) on delete set null;

create index if not exists support_enquiries_donation_id_idx
  on public.support_enquiries (donation_id)
  where donation_id is not null;
