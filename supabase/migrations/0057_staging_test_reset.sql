-- =============================================================================
-- 0057: "Reset for testing" (staging only; DECISIONS.md point 52) and the end an earlier payment belongs to.
--
-- - buyer_payments.auction_ends_at: the end of the auction that made the payment. buyer_payment_on_sold() records it,
--   and no longer lets an old payment of an earlier end stand in for the new winner's (settlement refuses such a
--   payment too, lib/settlement.ts).
-- - staging_reset_auction(): deletes the bids, holds, payments, offers, seat purchases, documents and notifications of
--   one auction and starts it again as live. Only the service role can call it, and the app refuses to unless the
--   build is NEXT_PUBLIC_APP_ENV=staging (the button, and /api/staging/reset-auction, which answers 403 otherwise).
--   Test data only: it also removes invoices and receipts, which are otherwise final.
--
-- Idempotent: safe to run more than once. Nothing is dropped.
-- =============================================================================

alter table public.buyer_payments add column if not exists auction_ends_at timestamptz;

create or replace function public.buyer_payment_on_sold()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_hold text;
begin
  if new.is_demo or new.status::text <> 'sold' or old.status::text = 'sold'
     or new.leading_bidder_id is null or coalesce(new.current_bid, 0) <= 0 then
    return null;
  end if;
  -- A payment already there for this end of the auction (a retry): keep it. One left from an EARLIER end is never
  -- reused for the new winner; if it still blocks a new one, say so (the sale then needs an admin).
  if exists (select 1 from public.buyer_payments where auction_id = new.id and (auction_ends_at is null or auction_ends_at = new.ends_at)) then
    return null;
  end if;
  if exists (select 1 from public.buyer_payments where auction_id = new.id and status not in ('unpaid', 'cancelled')) then
    raise warning 'auction % has an active payment from an earlier end; no payment was made for the new winner', new.id;
    return null;
  end if;
  select stripe_payment_intent_id into v_hold
    from public.bid_holds
   where auction_id = new.id and user_id = new.leading_bidder_id and status::text in ('authorized', 'captured')
   order by created_at desc limit 1;
  insert into public.buyer_payments (auction_id, winner_id, seller_id, winning_bid, premium_amount, hold_payment_intent_id, auction_ends_at)
  values (new.id, new.leading_bidder_id, new.seller_id, new.current_bid, public.buyers_premium(new.current_bid), v_hold, new.ends_at);
  perform public.call_app_job('/api/stripe/settle');
  return null;
end $$;

create or replace function public.staging_reset_auction(p_auction uuid, p_minutes integer)
returns timestamptz language plpgsql security definer set search_path = public as $$
declare
  v_ends timestamptz;
begin
  if p_minutes is null or p_minutes < 1 or p_minutes > 1440 then
    raise exception 'minutes must be between 1 and 1440';
  end if;
  if not exists (select 1 from public.auctions where id = p_auction) then
    raise exception 'no such auction';
  end if;
  v_ends := now() + make_interval(mins => p_minutes);

  -- Issued documents are final; for test data they go too (the triggers are switched off for this transaction only).
  alter table public.receipts disable trigger receipts_immutable;
  alter table public.invoices disable trigger invoices_immutable;
  delete from public.receipts where auction_id = p_auction;
  delete from public.invoices where auction_id = p_auction;
  alter table public.invoices enable trigger invoices_immutable;
  alter table public.receipts enable trigger receipts_immutable;

  delete from public.premium_seat_waitlist where auction_id = p_auction;
  delete from public.premium_seat_purchases where auction_id = p_auction;
  delete from public.post_auction_turns where auction_id = p_auction;
  delete from public.post_auction_offers where auction_id = p_auction;
  delete from public.second_chance_offers where auction_id = p_auction;
  delete from public.sale_reports where auction_id = p_auction;
  delete from public.conversations where auction_id = p_auction;
  delete from public.buyer_payments where auction_id = p_auction;
  delete from public.cancellation_cases where auction_id = p_auction;
  delete from public.voided_bids where auction_id = p_auction;
  delete from public.bids where auction_id = p_auction;
  delete from public.bid_holds where auction_id = p_auction;
  delete from public.notifications where auction_id = p_auction;

  update public.auctions
     set status = 'live'::public.auction_status,
         starts_at = now() - interval '1 minute',
         ends_at = v_ends,
         current_bid = null, leading_bidder_id = null, bid_count = 0, reserve_met = false,
         premium_seat_until = null, premium_seat_source = null,
         post_auction_until = null, post_auction_closed_at = null, post_auction_close_reason = null,
         sold_via = null, final_price = null, buyer_id = null,
         result_voided_at = null, result_void_reason = null, result_void_note = null,
         paused_at = null, pause_category = null
   where id = p_auction;
  return v_ends;
end $$;
revoke all on function public.staging_reset_auction(uuid, integer) from public, anon, authenticated;
grant execute on function public.staging_reset_auction(uuid, integer) to service_role;
