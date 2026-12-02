-- Add a durable donor-facing reference to each donation.
-- Existing donation IDs and records are preserved; legacy references are derived from their UUIDs.
alter table public.donations
  add column if not exists donation_reference text;

update public.donations
set donation_reference = 'SUDF-' || upper(substr(replace(id::text, '-', ''), 1, 8))
where donation_reference is null;

alter table public.donations
  alter column donation_reference
  set default ('SUDF-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)));

alter table public.donations
  alter column donation_reference set not null;

create unique index if not exists donations_donation_reference_uidx
  on public.donations (donation_reference);
