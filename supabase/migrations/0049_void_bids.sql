-- 0049: cancelling a bid and voiding a result (Terms and Conditions section 13).
-- Biddr may cancel a bid, or declare an auction's result void, for a technical error, suspected manipulation
-- or fraud, a material error in the listing, or because the law requires it.
--  * A cancelled bid moves from `bids` to `voided_bids` (the audit trail: who, when, why). Everything that reads
--    bids (history, settlement, post-auction ranking) then ignores it with no further change. The auction's
--    current bid, leading bidder, bid count and reserve flag are worked out again from the bids that remain.
--  * A voided result is recorded on the auction (result_voided_*); the auction itself goes to "withdrawn".
-- Idempotent; nothing is dropped.

create table if not exists public.voided_bids (
  id                       uuid primary key,
  auction_id               uuid not null,
  bidder_id                uuid not null,
  amount                   integer not null,
  stripe_payment_intent_id text,
  bid_created_at           timestamptz not null,
  voided_at                timestamptz not null default now(),
  voided_by                uuid,
  reason                   text not null check (reason in ('technical_error', 'manipulation_or_fraud', 'listing_error', 'legal_requirement')),
  note                     text not null check (char_length(note) between 3 and 1000),
  was_leading              boolean not null default false
);
create index if not exists voided_bids_auction_idx on public.voided_bids (auction_id, voided_at desc);
alter table public.voided_bids enable row level security;
revoke all on public.voided_bids from anon, authenticated;
grant all on public.voided_bids to service_role;

alter table public.auctions add column if not exists result_voided_at timestamptz;
alter table public.auctions add column if not exists result_void_reason text;
alter table public.auctions add column if not exists result_void_note text;

-- -----------------------------------------------------------------------------
-- Cancel one bid on a live auction (called by the admin action with the service role).
-- -----------------------------------------------------------------------------
create or replace function public.admin_cancel_bid(p_bid uuid, p_reason text, p_note text, p_admin uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_bid     public.bids%rowtype;
  v_auction public.auctions%rowtype;
  v_top     record;
  v_count   integer;
  v_reserve integer;
  v_was_leading boolean;
begin
  select * into v_bid from public.bids where id = p_bid for update;
  if not found then
    raise exception 'BID_NOT_FOUND' using errcode = 'P0001';
  end if;
  select * into v_auction from public.auctions where id = v_bid.auction_id for update;
  if v_auction.status <> 'live' then
    raise exception 'AUCTION_NOT_LIVE' using errcode = 'P0001';
  end if;
  v_was_leading := v_auction.leading_bidder_id = v_bid.bidder_id and v_auction.current_bid = v_bid.amount;

  insert into public.voided_bids (id, auction_id, bidder_id, amount, stripe_payment_intent_id, bid_created_at, voided_by, reason, note, was_leading)
  values (v_bid.id, v_bid.auction_id, v_bid.bidder_id, v_bid.amount, v_bid.stripe_payment_intent_id, v_bid.created_at, p_admin, p_reason, btrim(p_note), v_was_leading);
  delete from public.bids where id = p_bid;

  select bidder_id, amount into v_top from public.bids
   where auction_id = v_auction.id order by amount desc, created_at asc limit 1;
  select count(*) into v_count from public.bids where auction_id = v_auction.id;
  select reserve_price into v_reserve from public.auction_private where auction_id = v_auction.id;

  update public.auctions
     set current_bid       = v_top.amount,
         leading_bidder_id = v_top.bidder_id,
         bid_count         = v_count,
         reserve_met       = (v_top.amount is not null and (v_reserve is null or v_top.amount >= v_reserve))
   where id = v_auction.id;

  return jsonb_build_object(
    'auction_id', v_auction.id,
    'bidder_id', v_bid.bidder_id,
    'amount', v_bid.amount,
    'was_leading', v_was_leading,
    'current_bid', v_top.amount,
    'leading_bidder_id', v_top.bidder_id,
    'bid_count', v_count,
    'bidder_has_other_bids', exists (select 1 from public.bids where auction_id = v_auction.id and bidder_id = v_bid.bidder_id)
  );
end $$;
revoke all on function public.admin_cancel_bid(uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function public.admin_cancel_bid(uuid, text, text, uuid) to service_role;

-- -----------------------------------------------------------------------------
-- Notifications: the bidder whose bid was cancelled; everyone affected by a voided result.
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
      'cancellation_fee_invoiced', 'cancellation_fee_reminder', 'cancellation_fee_overdue', 'cancellation_fee_paid',
      'bid_cancelled', 'result_voided'];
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
    when 'bid_cancelled' then true
    when 'result_voided' then true
    else false
  end;
$$;
