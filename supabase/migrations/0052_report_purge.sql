-- 0052: purge the seller's report uploads 12 months after the auction ended.
--
-- What is deleted (daily job /api/reports/purge, files first, then the references):
--  - the dealer inspection report files the seller uploaded (auction_private.dealer_report_paths, bucket
--    inspection-uploads) and the redacted public copy (auctions.inspection_report_url, bucket inspection-reports);
--  - the history report files the seller uploaded (auction_private.history_report_paths, bucket inspection-uploads).
-- The listing keeps a note that a report existed ("Report provided. File removed after 12 months."): the public
-- columns inspection_report_purged_at / history_report_purged_at. The "Dealer inspected" badge (inspection_type)
-- stays.
-- An auction is skipped while it has an open dispute (auction_has_open_dispute) and purged on a later run once
-- everything is closed: an open seller cancellation case, an unresolved listing report, a payment dispute (chargeback)
-- or an open "Report a problem" case.
-- Idempotent; nothing is dropped.

alter table public.auction_private add column if not exists reports_purged_at timestamptz;
alter table public.auctions add column if not exists inspection_report_purged_at timestamptz;
alter table public.auctions add column if not exists history_report_purged_at timestamptz;

-- Stripe payment disputes (chargebacks), kept by the webhook (charge.dispute.*). Service role only.
create table if not exists public.payment_disputes (
  id                text primary key,            -- Stripe dispute id (dp_...)
  auction_id        uuid,                        -- no foreign key: the record outlives the auction
  payment_intent_id text,
  charge_id         text,
  status            text not null,               -- Stripe's status
  is_open           boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  closed_at         timestamptz
);
create index if not exists payment_disputes_auction_idx on public.payment_disputes (auction_id) where is_open;
alter table public.payment_disputes enable row level security;
-- No policies: only the service role reads or writes it.

create or replace function public.auction_has_open_dispute(p_auction uuid)
returns boolean language sql stable as $$
  select exists (select 1 from public.cancellation_cases where auction_id = p_auction and status in ('draft', 'invoiced'))
      or exists (select 1 from public.listing_reports where auction_id = p_auction and status = 'open')
      or exists (select 1 from public.payment_disputes where auction_id = p_auction and is_open)
      or exists (select 1 from public.sale_reports where auction_id = p_auction and status <> 'resolved');
$$;
revoke all on function public.auction_has_open_dispute(uuid) from public, anon, authenticated;
grant execute on function public.auction_has_open_dispute(uuid) to service_role;

-- Auctions whose reports are due: ended (or withdrawn) more than 12 months ago, with files still there, no open dispute.
create or replace function public.reports_due_for_purge(p_limit integer default 100)
returns table (auction_id uuid)
language sql stable as $$
  select a.id
    from public.auctions a
    join public.auction_private p on p.auction_id = a.id
   where a.status in ('ended', 'sold', 'reserve_not_met', 'withdrawn')
     and a.ends_at is not null
     and a.ends_at < now() - interval '12 months'
     and p.reports_purged_at is null
     and (jsonb_array_length(coalesce(p.dealer_report_paths, '[]'::jsonb)) > 0
          or jsonb_array_length(coalesce(p.history_report_paths, '[]'::jsonb)) > 0
          or a.inspection_report_url is not null)
     and not public.auction_has_open_dispute(a.id)
   order by a.ends_at
   limit greatest(p_limit, 1);
$$;
revoke all on function public.reports_due_for_purge(integer) from public, anon, authenticated;
grant execute on function public.reports_due_for_purge(integer) to service_role;

select cron.schedule('purge-old-reports', '29 4 * * *', $$select public.call_app_job('/api/reports/purge')$$);
