-- =============================================================================
-- 0056: Premium seats: money safety (DECISIONS.md point 51).
--
-- - premium_seat_purchases.expired_at: set when a paid seat no longer counts (its auction ended or
--   was withdrawn, or the seat lapsed). The unique index "one paid seat per auction" now covers only
--   ACTIVE paid seats (status 'paid' and expired_at is null), so a seller can buy a new seat for an
--   auction whose earlier seat is over (the old index made that second payment impossible to record,
--   after the card had been charged). Paid seats whose seat is already over are marked expired here.
--   The old index is replaced, not just added to: it is the one thing that blocked the second seat.
-- - Notification type premium_seat_problem: told to every admin when a seat payment had to be
--   refunded automatically (or the refund itself failed).
--
-- Idempotent: safe to run more than once.
-- =============================================================================

alter table public.premium_seat_purchases add column if not exists expired_at timestamptz;

-- Paid seats that are over: the auction no longer carries a paid seat, or it has lapsed.
update public.premium_seat_purchases p
   set expired_at = coalesce(least(a.premium_seat_until, now()), now())
  from public.auctions a
 where a.id = p.auction_id
   and p.status = 'paid'
   and p.expired_at is null
   and (a.premium_seat_source is distinct from 'paid'
        or a.premium_seat_until is null
        or a.premium_seat_until <= now()
        or a.status not in ('upcoming', 'live'));

drop index if exists public.premium_seat_purchases_one_paid;
create unique index if not exists premium_seat_purchases_one_active_paid
  on public.premium_seat_purchases (auction_id) where status = 'paid' and expired_at is null;

-- Notifications. Widen-only, as in earlier migrations.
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
      'bid_cancelled', 'result_voided', 'admin_notice',
      'premium_seat_problem'];
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  if v_def is null or exists (select 1 from unnest(v_types) as t(v) where position(quote_literal(t.v) in v_def) = 0) then
    alter table public.notifications drop constraint if exists notifications_type_check;
    execute format('alter table public.notifications add constraint notifications_type_check check (type in (%s))',
      (select string_agg(quote_literal(t), ', ') from unnest(v_types) t));
  end if;
end $$;
