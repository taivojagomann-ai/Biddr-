-- =============================================================================
-- Seller cancellation fee (Terms and Conditions section 5.6).
--  * cancellation_cases: one fee per auction that a seller withdrew without Biddr's consent
--    or didn't complete. An admin opens it (draft), issues the invoice (14 days to pay),
--    marks it paid, or waives it with an exception. The fee is NOT charged to a card; it is
--    invoiced and paid by the seller (marked paid by an admin).
--  * cancellation_events: what happened to a case, when and by whom.
--  * cancellation_exceptions: why no fee is payable (events outside the seller's control,
--    the buyer failing to complete, Biddr confirming in writing that no fee applies).
--  * fee block: a seller whose invoice is overdue can't create listings or bid until it is paid.
--  * Reminder on day 7 and overdue notice on day 15 after the invoice (daily job).
-- Idempotent: safe to run more than once. Drops no tables, columns or data.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Cases
-- -----------------------------------------------------------------------------
create table if not exists public.cancellation_cases (
  id                uuid primary key default gen_random_uuid(),
  -- No foreign keys to users or auctions: the record (and its invoice) must outlive them.
  seller_id         uuid not null,
  auction_id        uuid not null,
  reason            text not null check (reason in ('withdrawn_active', 'refused_to_sell', 'other')),
  status            text not null default 'draft' check (status in ('draft', 'invoiced', 'paid', 'waived', 'cancelled')),
  -- The highest (or final) bid the fee is based on; null when there were no bids.
  basis_bid_eur     integer check (basis_bid_eur is null or basis_bid_eur > 0),
  fee_eur           integer not null check (fee_eur >= 350),
  note              text,
  invoice_id        uuid,
  invoiced_at       timestamptz,
  due_at            timestamptz,
  reminder_sent_at  timestamptz,
  overdue_at        timestamptz,
  paid_at           timestamptz,
  payment_reference text,
  created_by        uuid,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
-- One fee per auction (a cancelled case can be opened again).
create unique index if not exists cancellation_cases_one_per_auction
  on public.cancellation_cases (auction_id) where status <> 'cancelled';
create index if not exists cancellation_cases_seller_idx on public.cancellation_cases (seller_id, created_at desc);
create index if not exists cancellation_cases_status_idx on public.cancellation_cases (status, due_at);

alter table public.cancellation_cases enable row level security;
revoke all on public.cancellation_cases from anon, authenticated;
grant select on public.cancellation_cases to authenticated;
grant all on public.cancellation_cases to service_role;
drop policy if exists "sellers read their cancellation cases" on public.cancellation_cases;
create policy "sellers read their cancellation cases" on public.cancellation_cases
  for select to authenticated using (seller_id = auth.uid() and status <> 'draft' and status <> 'cancelled');

create table if not exists public.cancellation_events (
  id         uuid primary key default gen_random_uuid(),
  case_id    uuid not null references public.cancellation_cases (id) on delete cascade,
  kind       text not null check (kind in (
    'opened', 'invoiced', 'reminder_sent', 'overdue', 'paid', 'waived', 'cancelled', 'settings_changed', 'note')),
  actor_id   uuid,
  details    jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists cancellation_events_case_idx on public.cancellation_events (case_id, created_at);
alter table public.cancellation_events enable row level security;
revoke all on public.cancellation_events from anon, authenticated;
grant all on public.cancellation_events to service_role;

create table if not exists public.cancellation_exceptions (
  id         uuid primary key default gen_random_uuid(),
  case_id    uuid not null references public.cancellation_cases (id) on delete cascade,
  kind       text not null check (kind in ('outside_control', 'buyer_failed', 'biddr_consent_no_fee', 'other')),
  note       text not null check (length(btrim(note)) > 0),
  decided_by uuid,
  created_at timestamptz not null default now(),
  unique (case_id)
);
alter table public.cancellation_exceptions enable row level security;
revoke all on public.cancellation_exceptions from anon, authenticated;
grant all on public.cancellation_exceptions to service_role;

-- -----------------------------------------------------------------------------
-- The fee for an auction: the buyer fee on the final or highest bid, at least EUR 350;
-- EUR 350 when there are no bids (Terms 5.6).
-- -----------------------------------------------------------------------------
create or replace function public.cancellation_fee_for(p_auction uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
           'basis_bid', s.b,
           'fee', case when s.b is null then 350 else greatest(350, public.buyers_premium(s.b)) end)
    from (
      select case when a.bid_count > 0 then coalesce(a.final_price, a.current_bid) end as b
        from public.auctions a
       where a.id = p_auction
    ) s
$$;
revoke all on function public.cancellation_fee_for(uuid) from public, anon, authenticated;
grant execute on function public.cancellation_fee_for(uuid) to service_role;

-- -----------------------------------------------------------------------------
-- Fee block: an invoice that is past its due date and not paid.
-- -----------------------------------------------------------------------------
create or replace function public.seller_fee_blocked(p_user uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.cancellation_cases
     where seller_id = p_user and status = 'invoiced' and due_at is not null and due_at < now()
  )
$$;
revoke all on function public.seller_fee_blocked(uuid) from public, anon, authenticated;
grant execute on function public.seller_fee_blocked(uuid) to service_role;

-- New listings: not while an overdue cancellation fee is unpaid (seller sessions only).
create or replace function public.auctions_require_fee_paid()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and public.seller_fee_blocked(new.seller_id) then
    raise exception 'FEE_BLOCKED' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists auctions_require_fee_paid on public.auctions;
create trigger auctions_require_fee_paid before insert on public.auctions
  for each row execute function public.auctions_require_fee_paid();

-- Bids: not while an overdue cancellation fee is unpaid.
create or replace function public.bids_require_fee_paid()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and public.seller_fee_blocked(new.bidder_id) then
    raise exception 'FEE_BLOCKED' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists bids_require_fee_paid on public.bids;
create trigger bids_require_fee_paid before insert on public.bids
  for each row execute function public.bids_require_fee_paid();

-- -----------------------------------------------------------------------------
-- VAT on the fee: by default the rate of the country the car is in (as for the buyer fee);
-- an admin can set a fixed rate (Admin → Cancellations).
-- -----------------------------------------------------------------------------
insert into public.site_settings (key, value) values
  ('cancellation_fee_vat_mode', '"car_country"'::jsonb),
  ('cancellation_fee_vat_percent', '24'::jsonb)
on conflict (key) do nothing;

-- -----------------------------------------------------------------------------
-- Notifications (widen-only) and which of them are emailed.
-- -----------------------------------------------------------------------------
do $$
declare
  v_def text;
  v_types text[] := array['question', 'answer', 'outbid', 'listing_approved', 'listing_rejected',
      'auction_live', 'auction_ended', 'auction_won', 'listing_submitted',
      'watch_ending_soon', 'watch_live', 'inspection_rejected',
      'withdrawal_approved', 'withdrawal_declined',
      'seller_decided', 'inspection_decision_reminder', 'inspection_decision_expired',
      'history_report_rejected', 'premium_due', 'premium_paid', 'premium_failed',
      'make_suggested', 'premium_reminder', 'premium_unpaid', 'buyer_did_not_pay',
      'second_chance_offer', 'second_chance_closed', 'bidding_unblocked',
      'new_message', 'report_opened', 'report_resolved', 'account_blocked', 'selling_unblocked',
      'viewing_update', 'conversation_reported', 'messaging_unblocked',
      'identity_required', 'identity_verified', 'listing_on_hold', 'listing_needs_check',
      'receipt_ready', 'listing_edited',
      'premium_seat_paid', 'premium_seat_refunded', 'premium_seat_available',
      'post_auction_opened', 'post_auction_turn', 'post_auction_offer', 'post_auction_accepted',
      'post_auction_declined', 'post_auction_expiring', 'post_auction_turn_passed',
      'post_auction_turn_ended', 'post_auction_closed',
      'support_handover', 'support_message', 'support_reply', 'chatbot_budget',
      'business_submitted', 'business_checked', 'business_needs_changes',
      'hold_renewal_needed',
      'cancellation_fee_invoiced', 'cancellation_fee_reminder', 'cancellation_fee_overdue', 'cancellation_fee_paid'];
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  if v_def is null or exists (select 1 from unnest(v_types) as t(v) where position(quote_literal(t.v) in v_def) = 0) then
    alter table public.notifications drop constraint if exists notifications_type_check;
    execute format('alter table public.notifications add constraint notifications_type_check check (type in (%s))',
      (select string_agg(quote_literal(t), ', ') from unnest(v_types) t));
  end if;
end $$;

create or replace function public.notification_is_emailed(p_type text, p_data jsonb)
returns boolean language sql immutable as $$
  select case p_type
    when 'auction_won' then true
    when 'auction_ended' then coalesce(p_data->>'status', '') = 'sold'
    when 'premium_due' then true
    when 'premium_reminder' then true
    when 'premium_paid' then true
    when 'premium_unpaid' then true
    when 'buyer_did_not_pay' then coalesce(p_data->>'role', '') = 'seller'
    when 'second_chance_offer' then true
    when 'receipt_ready' then coalesce(p_data->>'receipt_type', '') = 'refund'
    when 'post_auction_opened' then true
    when 'post_auction_turn' then true
    when 'post_auction_offer' then true
    when 'post_auction_accepted' then true
    when 'post_auction_declined' then true
    when 'post_auction_expiring' then true
    when 'post_auction_turn_ended' then true
    when 'post_auction_closed' then true
    when 'hold_renewal_needed' then true
    when 'cancellation_fee_invoiced' then true
    when 'cancellation_fee_reminder' then true
    when 'cancellation_fee_overdue' then true
    when 'cancellation_fee_paid' then true
    else false
  end;
$$;

-- -----------------------------------------------------------------------------
-- Daily: reminder on day 7 and overdue notice on day 15 after the invoice.
-- (call_app_job does nothing until the site URL and cron secret exist in Vault.)
-- -----------------------------------------------------------------------------
select cron.schedule('cancellation-fee-job', '17 6 * * *', $$select public.call_app_job('/api/cancellations/process')$$);
