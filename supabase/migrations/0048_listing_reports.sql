-- Reports about a listing (Terms and Conditions section 14: "You can report illegal content or listings
-- using the Report function on a listing"). Anyone can report; Biddr reviews, decides and tells the reporter.
-- Idempotent; nothing is dropped.

create table if not exists public.listing_reports (
  id uuid primary key default gen_random_uuid(),
  auction_id uuid not null references public.auctions(id) on delete cascade,
  reporter_id uuid,
  reporter_email text not null check (char_length(reporter_email) between 5 and 254),
  reason text not null check (reason in ('illegal_content', 'stolen_vehicle', 'fraud_or_misleading', 'counterfeit_or_ip', 'other')),
  explanation text not null check (char_length(explanation) between 20 and 2000),
  status text not null default 'open' check (status in ('open', 'resolved')),
  decision text check (decision in ('no_action', 'listing_removed', 'listing_restricted', 'other_action')),
  decision_note text check (decision_note is null or char_length(decision_note) between 3 and 1000),
  decided_by uuid,
  decided_at timestamptz,
  reporter_informed_at timestamptz,
  ip_hash text,
  created_at timestamptz not null default now(),
  check ((status = 'open' and decision is null) or (status = 'resolved' and decision is not null and decision_note is not null))
);

create index if not exists listing_reports_status_idx on public.listing_reports (status, created_at desc);
create index if not exists listing_reports_auction_idx on public.listing_reports (auction_id);
-- One open report per reporter and listing.
create unique index if not exists listing_reports_one_open
  on public.listing_reports (auction_id, lower(reporter_email)) where status = 'open';

alter table public.listing_reports enable row level security;
revoke all on public.listing_reports from anon, authenticated;
grant all on public.listing_reports to service_role;
-- Reports are written by the site's API route (service role); signed-in reporters can see their own.
grant select on public.listing_reports to authenticated;
drop policy if exists "reporters read their listing reports" on public.listing_reports;
create policy "reporters read their listing reports" on public.listing_reports
  for select to authenticated using (reporter_id = auth.uid());

-- -----------------------------------------------------------------------------
-- Privacy Policy section 3: comparing a selfie with an identity document rests on explicit consent.
-- The member ticks a box before Stripe's page opens; the time is kept here.
-- -----------------------------------------------------------------------------
alter table public.profiles add column if not exists identity_selfie_consent_at timestamptz;
