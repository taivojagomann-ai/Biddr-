-- =============================================================================
-- 0044: Hold the full buyer fee before bidding (Bidding Terms section 4).
--
-- The card hold used to be a fixed EUR 500. It now covers the buyer fee on the bid
-- (5%, min 350, max 3,500, plus a 20% buffer capped at 3,500) and grows with higher
-- bids. This migration only adds what the server needs for that:
-- - bid_holds: when Stripe's authorisation expires (capture_before), a replacement
--   PaymentIntent that is being confirmed (pending_*), the hold PaymentIntent that was
--   replaced and still has to be cancelled (stale_*), and the failed-renewal flag.
-- - A BEFORE INSERT trigger on bids: a bid is refused when the bidder's hold is smaller
--   than the buyer fee on that bid (HOLD_TOO_SMALL) or its renewal failed
--   (HOLD_RENEWAL_NEEDED). place_bid itself is not touched. Demo listings are skipped.
--   Holds placed before this migration keep working for bids they already cover.
-- - Notification type hold_renewal_needed (widen-only) and its email.
-- - A job every 15 minutes that renews holds that would expire before the auction ends.
--
-- Idempotent: safe to run more than once. No tables, columns or data are dropped.
-- The notifications type check is replaced by a wider one (the same pattern as 0043).
-- =============================================================================

alter table public.bid_holds add column if not exists capture_before timestamptz;
alter table public.bid_holds add column if not exists pending_payment_intent_id text;
alter table public.bid_holds add column if not exists pending_amount integer;
alter table public.bid_holds add column if not exists stale_payment_intent_id text;
alter table public.bid_holds add column if not exists reauth_failed_at timestamptz;
alter table public.bid_holds add column if not exists reauth_notified_at timestamptz;

create index if not exists bid_holds_capture_before_idx
  on public.bid_holds (capture_before) where status = 'authorized';
create index if not exists bid_holds_stale_idx
  on public.bid_holds (stale_payment_intent_id) where stale_payment_intent_id is not null;

-- Members never read these columns (the 0001 grant lists its columns explicitly).

-- -----------------------------------------------------------------------------
-- A bid needs a hold that covers the buyer fee on it.
-- -----------------------------------------------------------------------------
create or replace function public.bids_require_hold_cover()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_demo boolean;
  v_hold record;
begin
  select is_demo into v_demo from public.auctions where id = new.auction_id;
  if coalesce(v_demo, false) then
    return new;
  end if;
  select amount, reauth_failed_at into v_hold from public.bid_holds
   where auction_id = new.auction_id and user_id = new.bidder_id and status = 'authorized'
   limit 1;
  if not found then
    return new; -- place_bid raises HOLD_REQUIRED for this
  end if;
  if v_hold.reauth_failed_at is not null then
    raise exception 'HOLD_RENEWAL_NEEDED' using errcode = 'P0001';
  end if;
  if v_hold.amount < public.buyers_premium(new.amount) then
    raise exception 'HOLD_TOO_SMALL' using errcode = 'P0001', detail = public.buyers_premium(new.amount)::text;
  end if;
  return new;
end $$;

drop trigger if exists bids_require_hold_cover on public.bids;
create trigger bids_require_hold_cover before insert on public.bids
  for each row execute function public.bids_require_hold_cover();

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
      'hold_renewal_needed'];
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
    else false
  end;
$$;

-- -----------------------------------------------------------------------------
-- Every 15 minutes: renew card holds that would expire before their auction ends.
-- (call_app_job does nothing until the site URL and cron secret exist in Vault.)
-- -----------------------------------------------------------------------------
select cron.schedule('reauthorize-bid-holds', '7-59/15 * * * *', $$select public.call_app_job('/api/stripe/reauthorize')$$);
