-- =============================================================================
-- 0039: Post-auction sale with the top bidders (DECISIONS.md point 12a).
--
-- When an auction ends with the reserve not met and at least one bid (not a demo
-- listing), the seller gets one 7-day window from the end of the auction to agree a
-- sale through Biddr with the top 3 distinct bidders, one at a time, highest first:
-- - post_auction_turns: the eligible bidders in order (position 1-3) and where each
--   turn stands ('waiting', 'active', 'declined', 'lapsed', 'won').
-- - post_auction_offers: offers between the seller and the bidder in turn. Each is at
--   least that bidder's own highest bid, open for 48 hours or until the window closes,
--   one open offer at a time (a counter replaces it), at most 6 per bidder.
-- - auctions: post_auction_until (the window's end), post_auction_closed_at and
--   post_auction_close_reason, and for every sale sold_via ('auction' or
--   'post_auction'), final_price and buyer_id.
-- - Accepting is binding: one transaction sets the auction to sold and creates the
--   buyer_payments row on the agreed price; the existing settlement then charges the
--   premium.
-- Writes only through the security definer functions below; RLS lets the seller read
-- every turn and offer of their auction and a bidder only their own, once their turn
-- has started. post_auction_tick() (pg_cron, every 15 minutes) sends expiry reminders,
-- expires offers, ends lapsed turns and closes windows.
--
-- Idempotent: safe to run more than once. No tables, columns or data are dropped;
-- existing sales get sold_via = 'auction' and final_price = their winning bid.
-- place_bid is not touched.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- auctions
-- -----------------------------------------------------------------------------
alter table public.auctions add column if not exists post_auction_until timestamptz;
alter table public.auctions add column if not exists post_auction_closed_at timestamptz;
alter table public.auctions add column if not exists post_auction_close_reason text;
alter table public.auctions add column if not exists sold_via text;
alter table public.auctions add column if not exists final_price integer;
alter table public.auctions add column if not exists buyer_id uuid references public.profiles (id);

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.auctions'::regclass
                  and conname = 'auctions_sold_via_check') then
    alter table public.auctions add constraint auctions_sold_via_check
      check (sold_via is null or sold_via in ('auction', 'post_auction'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.auctions'::regclass
                  and conname = 'auctions_final_price_check') then
    alter table public.auctions add constraint auctions_final_price_check
      check (final_price is null or final_price > 0);
  end if;
end $$;

create index if not exists auctions_post_auction_open_idx
  on public.auctions (post_auction_until) where post_auction_until is not null and post_auction_closed_at is null;

-- Existing sales were sold at the auction, at the winning bid.
update public.auctions
   set sold_via = 'auction', final_price = coalesce(final_price, current_bid), buyer_id = coalesce(buyer_id, leading_bidder_id)
 where status::text = 'sold' and sold_via is null;

-- A sale at the end of the auction records the same.
create or replace function public.auctions_record_sale()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.status::text = 'sold' and old.status::text = 'live' and new.sold_via is null then
    new.sold_via := 'auction';
    new.final_price := new.current_bid;
    new.buyer_id := new.leading_bidder_id;
  end if;
  return new;
end $$;
drop trigger if exists auctions_record_sale on public.auctions;
create trigger auctions_record_sale before update of status on public.auctions
  for each row execute function public.auctions_record_sale();

-- -----------------------------------------------------------------------------
-- Turns and offers
-- -----------------------------------------------------------------------------
create table if not exists public.post_auction_turns (
  auction_id   uuid not null references public.auctions (id) on delete cascade,
  bidder_id    uuid not null references public.profiles (id),
  position     smallint not null check (position between 1 and 3),
  highest_bid  integer not null check (highest_bid > 0),   -- euros: the bidder's own highest bid
  status       text not null default 'waiting' check (status in ('waiting', 'active', 'declined', 'lapsed', 'won')),
  started_at   timestamptz,
  ended_at     timestamptz,
  created_at   timestamptz not null default now(),
  primary key (auction_id, bidder_id),
  unique (auction_id, position)
);
create unique index if not exists post_auction_one_active_turn
  on public.post_auction_turns (auction_id) where status = 'active';
create index if not exists post_auction_turns_bidder_idx on public.post_auction_turns (bidder_id, status);

create table if not exists public.post_auction_offers (
  id            uuid primary key default gen_random_uuid(),
  auction_id    uuid not null references public.auctions (id) on delete cascade,
  bidder_id     uuid not null references public.profiles (id),
  from_user_id  uuid not null references public.profiles (id),
  to_user_id    uuid not null references public.profiles (id),
  amount        integer not null check (amount > 0),         -- whole euros
  status        text not null default 'open'
                check (status in ('open', 'accepted', 'declined', 'countered', 'expired', 'withdrawn')),
  expires_at    timestamptz not null,
  created_at    timestamptz not null default now(),
  responded_at  timestamptz,
  reminded_at   timestamptz
);
create unique index if not exists post_auction_one_open_offer
  on public.post_auction_offers (auction_id) where status = 'open';
create index if not exists post_auction_offers_auction_idx on public.post_auction_offers (auction_id, created_at);
create index if not exists post_auction_offers_expiry_idx on public.post_auction_offers (expires_at) where status = 'open';

-- buyer_payments: the accepted offer behind a post-auction sale.
alter table public.buyer_payments add column if not exists post_auction_offer_id uuid references public.post_auction_offers (id) on delete set null;

alter table public.post_auction_turns enable row level security;
alter table public.post_auction_offers enable row level security;
revoke all on public.post_auction_turns from anon, authenticated;
revoke all on public.post_auction_offers from anon, authenticated;
grant select on public.post_auction_turns to authenticated;
grant select on public.post_auction_offers to authenticated;
grant all on public.post_auction_turns to service_role;
grant all on public.post_auction_offers to service_role;

-- The seller of the auction (or an admin) reads everything; a bidder reads only their own
-- turn and offers, and only once their turn has started (waiting bidders see nothing).
create or replace function public.post_auction_is_seller(p_auction uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.auctions where id = p_auction and seller_id = auth.uid());
$$;
revoke all on function public.post_auction_is_seller(uuid) from public, anon;
grant execute on function public.post_auction_is_seller(uuid) to authenticated;

create or replace function public.post_auction_turn_started(p_auction uuid, p_bidder uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.post_auction_turns
                  where auction_id = p_auction and bidder_id = p_bidder and status <> 'waiting');
$$;
revoke all on function public.post_auction_turn_started(uuid, uuid) from public, anon;
grant execute on function public.post_auction_turn_started(uuid, uuid) to authenticated;

drop policy if exists "post-auction turns: seller and own started turn" on public.post_auction_turns;
create policy "post-auction turns: seller and own started turn" on public.post_auction_turns
  for select to authenticated using (
    public.post_auction_is_seller(auction_id)
    or (bidder_id = auth.uid() and status <> 'waiting')
    or public.is_admin()
  );

drop policy if exists "post-auction offers: seller and own bidder" on public.post_auction_offers;
create policy "post-auction offers: seller and own bidder" on public.post_auction_offers
  for select to authenticated using (
    public.post_auction_is_seller(auction_id)
    or (bidder_id = auth.uid() and public.post_auction_turn_started(auction_id, bidder_id))
    or public.is_admin()
  );

-- -----------------------------------------------------------------------------
-- Opening and closing the window
-- -----------------------------------------------------------------------------
create or replace function public.post_auction_open(p_auction uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_a public.auctions;
  v_until timestamptz;
  v_pos int := 0;
  v_first uuid;
  v_first_bid int;
  r record;
begin
  select * into v_a from public.auctions where id = p_auction for update;
  if v_a.id is null or v_a.status::text <> 'reserve_not_met' or v_a.is_demo or coalesce(v_a.bid_count, 0) = 0
     or v_a.post_auction_until is not null or exists (select 1 from public.post_auction_turns where auction_id = p_auction) then
    return;
  end if;
  v_until := coalesce(v_a.ends_at, now()) + interval '7 days';
  if v_until <= now() then
    return;
  end if;

  -- The top 3 distinct bidders by their own highest bid (ties: who reached it first).
  for r in
    select b.bidder_id, b.amount
      from (select distinct on (bidder_id) bidder_id, amount, created_at
              from public.bids
             where auction_id = p_auction and bidder_id <> v_a.seller_id
             order by bidder_id, amount desc, created_at asc) b
     where not public.bidder_blocked(b.bidder_id)
     order by b.amount desc, b.created_at asc
     limit 3
  loop
    v_pos := v_pos + 1;
    insert into public.post_auction_turns (auction_id, bidder_id, position, highest_bid, status, started_at)
    values (p_auction, r.bidder_id, v_pos, r.amount,
            case when v_pos = 1 then 'active' else 'waiting' end,
            case when v_pos = 1 then now() end)
    on conflict do nothing;
    if v_pos = 1 then
      v_first := r.bidder_id;
      v_first_bid := r.amount;
    end if;
  end loop;
  if v_pos = 0 then
    return;
  end if;

  update public.auctions set post_auction_until = v_until where id = p_auction;
  perform public.notify(v_a.seller_id, 'post_auction_opened', p_auction, null, null,
    jsonb_build_object('role', 'seller', 'until', v_until, 'bidders', v_pos));
  perform public.notify(v_first, 'post_auction_opened', p_auction, null, null,
    jsonb_build_object('role', 'bidder', 'until', v_until, 'highest_bid', v_first_bid));
end $$;
revoke all on function public.post_auction_open(uuid) from public, anon, authenticated;
grant execute on function public.post_auction_open(uuid) to service_role;

-- Closes the window without a sale: open offers withdrawn (or expired), the active turn
-- lapses, and the seller and the bidder in turn are told.
create or replace function public.post_auction_close(p_auction uuid, p_reason text)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_a public.auctions;
  v_bidder uuid;
begin
  select * into v_a from public.auctions where id = p_auction for update;
  if v_a.id is null or v_a.post_auction_until is null or v_a.post_auction_closed_at is not null then
    return false;
  end if;
  select bidder_id into v_bidder from public.post_auction_turns where auction_id = p_auction and status = 'active';
  update public.post_auction_offers
     set status = case when p_reason = 'expired' then 'expired' else 'withdrawn' end, responded_at = now()
   where auction_id = p_auction and status = 'open';
  update public.post_auction_turns set status = 'lapsed', ended_at = now()
   where auction_id = p_auction and status = 'active';
  update public.auctions set post_auction_closed_at = now(), post_auction_close_reason = p_reason where id = p_auction;
  perform public.notify(v_a.seller_id, 'post_auction_closed', p_auction, null, null,
    jsonb_build_object('role', 'seller', 'reason', p_reason));
  perform public.notify(v_bidder, 'post_auction_closed', p_auction, null, null,
    jsonb_build_object('role', 'bidder', 'reason', p_reason));
  return true;
end $$;
revoke all on function public.post_auction_close(uuid, text) from public, anon, authenticated;
grant execute on function public.post_auction_close(uuid, text) to service_role;

-- The auction ended with the reserve not met: open the window. Withdrawn while it's
-- open: close it.
create or replace function public.post_auction_on_status()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.status::text = 'live' and new.status::text = 'reserve_not_met' then
    perform public.post_auction_open(new.id);
  elsif old.status::text = 'reserve_not_met' and new.status::text = 'withdrawn' then
    perform public.post_auction_close(new.id, 'withdrawn');
  end if;
  return null;
end $$;
drop trigger if exists post_auction_on_status on public.auctions;
create trigger post_auction_on_status after update of status on public.auctions
  for each row execute function public.post_auction_on_status();

-- The seller lists the same car (VIN) again while the window is open: close it.
create or replace function public.post_auction_on_relist()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  for v_id in
    select id from public.auctions
     where id <> new.id and seller_id = new.seller_id and upper(vin) = upper(new.vin)
       and status::text = 'reserve_not_met' and post_auction_until > now() and post_auction_closed_at is null
  loop
    perform public.post_auction_close(v_id, 'relisted');
  end loop;
  return null;
end $$;
drop trigger if exists post_auction_on_relist on public.auctions;
create trigger post_auction_on_relist after insert on public.auctions
  for each row execute function public.post_auction_on_relist();

-- -----------------------------------------------------------------------------
-- Helpers for the functions members call
-- -----------------------------------------------------------------------------
create or replace function public.post_auction_window_open(p_a public.auctions)
returns boolean language sql stable set search_path = public as $$
  select p_a.status::text = 'reserve_not_met' and p_a.post_auction_until is not null
     and p_a.post_auction_until > now() and p_a.post_auction_closed_at is null;
$$;

-- A turn with 6 offers and none open can't go on: it lapses, so the seller may move on.
create or replace function public.post_auction_end_turn_if_spent(p_auction uuid, p_bidder uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_seller uuid;
begin
  if (select count(*) from public.post_auction_offers where auction_id = p_auction and bidder_id = p_bidder) >= 6
     and not exists (select 1 from public.post_auction_offers where auction_id = p_auction and status = 'open') then
    update public.post_auction_turns set status = 'lapsed', ended_at = now()
     where auction_id = p_auction and bidder_id = p_bidder and status = 'active';
    if found then
      select seller_id into v_seller from public.auctions where id = p_auction;
      perform public.notify(v_seller, 'post_auction_turn_ended', p_auction, null, null,
        jsonb_build_object('reason', 'max_offers', 'bidder_id', p_bidder));
    end if;
  end if;
end $$;
revoke all on function public.post_auction_end_turn_if_spent(uuid, uuid) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- Make an offer (or a counter, when the other side's offer is open)
-- Errors: NOT_AUTHENTICATED, NOT_FOUND, WINDOW_CLOSED, NOT_YOUR_TURN, TOO_LOW,
-- OFFER_WAITING (your own offer is still open), MAX_OFFERS.
-- -----------------------------------------------------------------------------
create or replace function public.post_auction_offer(p_auction_id uuid, p_amount integer)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_a public.auctions;
  v_turn public.post_auction_turns;
  v_open public.post_auction_offers;
  v_to uuid;
  v_id uuid;
  v_expires timestamptz;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'P0001';
  end if;
  select * into v_a from public.auctions where id = p_auction_id for update;
  if v_a.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
  if not public.post_auction_window_open(v_a) then
    raise exception 'WINDOW_CLOSED' using errcode = 'P0001';
  end if;
  select * into v_turn from public.post_auction_turns where auction_id = p_auction_id and status = 'active';
  if v_turn.bidder_id is null or (v_uid <> v_a.seller_id and v_uid <> v_turn.bidder_id) then
    raise exception 'NOT_YOUR_TURN' using errcode = 'P0001';
  end if;
  if p_amount is null or p_amount < v_turn.highest_bid then
    raise exception 'TOO_LOW' using errcode = 'P0001', detail = v_turn.highest_bid::text;
  end if;

  select * into v_open from public.post_auction_offers where auction_id = p_auction_id and status = 'open';
  if v_open.id is not null and v_open.from_user_id = v_uid then
    raise exception 'OFFER_WAITING' using errcode = 'P0001';
  end if;
  if (select count(*) from public.post_auction_offers where auction_id = p_auction_id and bidder_id = v_turn.bidder_id) >= 6 then
    raise exception 'MAX_OFFERS' using errcode = 'P0001';
  end if;

  -- A counter replaces the other side's open offer.
  if v_open.id is not null then
    update public.post_auction_offers set status = 'countered', responded_at = now() where id = v_open.id;
  end if;

  v_to := case when v_uid = v_a.seller_id then v_turn.bidder_id else v_a.seller_id end;
  v_expires := least(now() + interval '48 hours', v_a.post_auction_until);
  insert into public.post_auction_offers (auction_id, bidder_id, from_user_id, to_user_id, amount, expires_at)
  values (p_auction_id, v_turn.bidder_id, v_uid, v_to, p_amount, v_expires)
  returning id into v_id;

  perform public.notify(v_to, 'post_auction_offer', p_auction_id, null, v_uid,
    jsonb_build_object('offer_id', v_id, 'amount', p_amount, 'expires_at', v_expires,
                       'counter', v_open.id is not null,
                       'role', case when v_to = v_a.seller_id then 'seller' else 'bidder' end));
  return v_id;
end $$;
revoke all on function public.post_auction_offer(uuid, integer) from public, anon;
grant execute on function public.post_auction_offer(uuid, integer) to authenticated;

-- -----------------------------------------------------------------------------
-- Decline.
-- The bidder in turn: declines the car (their open offer or the seller's is closed too),
-- so the seller may move on. The seller: declines the bidder's open offer; the turn goes on.
-- Errors: NOT_AUTHENTICATED, NOT_FOUND, WINDOW_CLOSED, NOT_YOUR_TURN, NO_OPEN_OFFER.
-- -----------------------------------------------------------------------------
create or replace function public.post_auction_decline(p_auction_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_a public.auctions;
  v_turn public.post_auction_turns;
  v_open public.post_auction_offers;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'P0001';
  end if;
  select * into v_a from public.auctions where id = p_auction_id for update;
  if v_a.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
  if not public.post_auction_window_open(v_a) then
    raise exception 'WINDOW_CLOSED' using errcode = 'P0001';
  end if;
  select * into v_turn from public.post_auction_turns where auction_id = p_auction_id and status = 'active';
  if v_turn.bidder_id is null or (v_uid <> v_a.seller_id and v_uid <> v_turn.bidder_id) then
    raise exception 'NOT_YOUR_TURN' using errcode = 'P0001';
  end if;
  select * into v_open from public.post_auction_offers where auction_id = p_auction_id and status = 'open';

  if v_uid = v_turn.bidder_id then
    update public.post_auction_offers set status = 'declined', responded_at = now() where id = v_open.id;
    update public.post_auction_turns set status = 'declined', ended_at = now()
     where auction_id = p_auction_id and bidder_id = v_uid;
    perform public.notify(v_a.seller_id, 'post_auction_declined', p_auction_id, null, v_uid,
      jsonb_build_object('role', 'seller', 'by', 'bidder', 'amount', v_open.amount));
  else
    if v_open.id is null or v_open.to_user_id <> v_uid then
      raise exception 'NO_OPEN_OFFER' using errcode = 'P0001';
    end if;
    update public.post_auction_offers set status = 'declined', responded_at = now() where id = v_open.id;
    perform public.notify(v_turn.bidder_id, 'post_auction_declined', p_auction_id, null, v_uid,
      jsonb_build_object('role', 'bidder', 'by', 'seller', 'amount', v_open.amount));
    perform public.post_auction_end_turn_if_spent(p_auction_id, v_turn.bidder_id);
  end if;
end $$;
revoke all on function public.post_auction_decline(uuid) from public, anon;
grant execute on function public.post_auction_decline(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- The seller moves on to the next eligible bidder: only when no turn is active (the
-- current bidder declined, their offer expired unanswered, or they didn't pay).
-- Errors: NOT_AUTHENTICATED, NOT_FOUND, NOT_SELLER, WINDOW_CLOSED, TURN_ACTIVE, NO_NEXT_BIDDER.
-- -----------------------------------------------------------------------------
create or replace function public.post_auction_next_bidder(p_auction_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_a public.auctions;
  v_next public.post_auction_turns;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'P0001';
  end if;
  select * into v_a from public.auctions where id = p_auction_id for update;
  if v_a.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_a.seller_id <> v_uid then
    raise exception 'NOT_SELLER' using errcode = 'P0001';
  end if;
  if not public.post_auction_window_open(v_a) then
    raise exception 'WINDOW_CLOSED' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.post_auction_turns where auction_id = p_auction_id and status = 'active') then
    raise exception 'TURN_ACTIVE' using errcode = 'P0001';
  end if;
  select * into v_next from public.post_auction_turns
   where auction_id = p_auction_id and status = 'waiting' order by position limit 1;
  if v_next.bidder_id is null then
    raise exception 'NO_NEXT_BIDDER' using errcode = 'P0001';
  end if;
  update public.post_auction_turns set status = 'active', started_at = now()
   where auction_id = p_auction_id and bidder_id = v_next.bidder_id;
  perform public.notify(v_next.bidder_id, 'post_auction_turn', p_auction_id, null, v_uid,
    jsonb_build_object('until', v_a.post_auction_until, 'highest_bid', v_next.highest_bid));
  perform public.notify(v_uid, 'post_auction_turn_passed', p_auction_id, null, null,
    jsonb_build_object('position', v_next.position, 'bidder_id', v_next.bidder_id));
  return v_next.bidder_id;
end $$;
revoke all on function public.post_auction_next_bidder(uuid) from public, anon;
grant execute on function public.post_auction_next_bidder(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- Accept: binding for both sides. One transaction: the buyer_payments row on the agreed
-- price (first, so the sold-auction trigger doesn't make one at the auction's high bid),
-- the auction sold after the auction, every other offer and the window closed.
-- Returns the buyer_payments id; the settlement job charges the premium.
-- Errors: NOT_AUTHENTICATED, OFFER_NOT_OPEN, NOT_FOR_YOU, WINDOW_CLOSED.
-- -----------------------------------------------------------------------------
create or replace function public.post_auction_accept(p_offer_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_o public.post_auction_offers;
  v_a public.auctions;
  v_hold text;
  v_payment uuid;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'P0001';
  end if;
  select auction_id into v_a.id from public.post_auction_offers where id = p_offer_id;
  if v_a.id is null then
    raise exception 'OFFER_NOT_OPEN' using errcode = 'P0001';
  end if;
  -- The auction first, then the offer: the same lock order as the other functions.
  select * into v_a from public.auctions where id = v_a.id for update;
  select * into v_o from public.post_auction_offers where id = p_offer_id for update;
  if v_o.status <> 'open' or v_o.expires_at <= now() then
    raise exception 'OFFER_NOT_OPEN' using errcode = 'P0001';
  end if;
  if v_o.to_user_id <> v_uid then
    raise exception 'NOT_FOR_YOU' using errcode = 'P0001';
  end if;
  if not public.post_auction_window_open(v_a) then
    raise exception 'WINDOW_CLOSED' using errcode = 'P0001';
  end if;

  -- The buyer's card hold from the auction (released when it ended): its card is
  -- charged off-session for the premium.
  select stripe_payment_intent_id into v_hold from public.bid_holds
   where auction_id = v_a.id and user_id = v_o.bidder_id
   order by created_at desc limit 1;

  if not v_a.is_demo then
    insert into public.buyer_payments (auction_id, winner_id, seller_id, winning_bid, premium_amount, hold_payment_intent_id, post_auction_offer_id)
    values (v_a.id, v_o.bidder_id, v_a.seller_id, v_o.amount, public.buyers_premium(v_o.amount), v_hold, v_o.id)
    returning id into v_payment;
  end if;

  update public.post_auction_offers set status = 'accepted', responded_at = now() where id = v_o.id;
  update public.post_auction_offers set status = 'withdrawn', responded_at = now()
   where auction_id = v_a.id and status = 'open' and id <> v_o.id;
  update public.post_auction_turns set status = 'won', ended_at = now()
   where auction_id = v_a.id and bidder_id = v_o.bidder_id;
  update public.auctions
     set status = 'sold', sold_via = 'post_auction', final_price = v_o.amount, buyer_id = v_o.bidder_id,
         post_auction_closed_at = now(), post_auction_close_reason = 'sold'
   where id = v_a.id;

  perform public.notify(v_o.bidder_id, 'post_auction_accepted', v_a.id, null, v_uid,
    jsonb_build_object('role', 'buyer', 'amount', v_o.amount, 'premium', public.buyers_premium(v_o.amount)));
  perform public.notify(v_a.seller_id, 'post_auction_accepted', v_a.id, null, v_uid,
    jsonb_build_object('role', 'seller', 'amount', v_o.amount));
  if v_payment is not null then
    perform public.call_app_job('/api/stripe/settle');
  end if;
  return v_payment;
end $$;
revoke all on function public.post_auction_accept(uuid) from public, anon;
grant execute on function public.post_auction_accept(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- The buyer didn't complete the premium in time: the sale lapses (the server calls this
-- after cancelling the payment). The auction goes back to "reserve not met"; the buyer's
-- turn has passed; the seller may move on while the window is open.
-- -----------------------------------------------------------------------------
create or replace function public.post_auction_sale_lapsed(p_payment_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_p public.buyer_payments;
  v_a public.auctions;
  v_open boolean;
begin
  select * into v_p from public.buyer_payments where id = p_payment_id;
  if v_p.id is null or v_p.post_auction_offer_id is null or v_p.status not in ('cancelled', 'unpaid') then
    return false;
  end if;
  select * into v_a from public.auctions where id = v_p.auction_id for update;
  if v_a.status::text <> 'sold' or v_a.sold_via is distinct from 'post_auction' or v_a.buyer_id is distinct from v_p.winner_id then
    return false;
  end if;
  v_open := v_a.post_auction_until > now();
  update public.auctions
     set status = 'reserve_not_met', sold_via = null, final_price = null, buyer_id = null,
         post_auction_closed_at = case when v_open then null else now() end,
         post_auction_close_reason = case when v_open then null else 'expired' end
   where id = v_a.id;
  update public.post_auction_turns set status = 'lapsed', ended_at = now()
   where auction_id = v_a.id and bidder_id = v_p.winner_id;
  perform public.notify(v_a.seller_id, 'post_auction_turn_ended', v_a.id, null, null,
    jsonb_build_object('reason', 'unpaid', 'bidder_id', v_p.winner_id, 'window_open', v_open));
  return true;
end $$;
revoke all on function public.post_auction_sale_lapsed(uuid) from public, anon, authenticated;
grant execute on function public.post_auction_sale_lapsed(uuid) to service_role;

-- -----------------------------------------------------------------------------
-- Every 15 minutes: reminders 6 hours before an offer expires, expired offers (an offer
-- to the bidder that expired unanswered ends their turn), and windows past their end.
-- -----------------------------------------------------------------------------
create or replace function public.post_auction_tick()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r record;
  v_reminded int := 0;
  v_expired int := 0;
  v_lapsed int := 0;
  v_closed int := 0;
begin
  for r in
    update public.post_auction_offers set reminded_at = now()
     where status = 'open' and reminded_at is null and expires_at > now() and expires_at <= now() + interval '6 hours'
    returning auction_id, to_user_id, amount, expires_at
  loop
    perform public.notify(r.to_user_id, 'post_auction_expiring', r.auction_id, null, null,
      jsonb_build_object('amount', r.amount, 'expires_at', r.expires_at));
    v_reminded := v_reminded + 1;
  end loop;

  for r in
    update public.post_auction_offers set status = 'expired', responded_at = now()
     where status = 'open' and expires_at <= now()
    returning auction_id, bidder_id, to_user_id
  loop
    v_expired := v_expired + 1;
    if r.to_user_id = r.bidder_id then
      -- The bidder let the seller's offer expire: their turn has passed.
      update public.post_auction_turns set status = 'lapsed', ended_at = now()
       where auction_id = r.auction_id and bidder_id = r.bidder_id and status = 'active';
      if found then
        v_lapsed := v_lapsed + 1;
        perform public.notify((select seller_id from public.auctions where id = r.auction_id), 'post_auction_turn_ended',
          r.auction_id, null, null, jsonb_build_object('reason', 'expired', 'bidder_id', r.bidder_id));
      end if;
    else
      perform public.post_auction_end_turn_if_spent(r.auction_id, r.bidder_id);
    end if;
  end loop;

  for r in
    select id from public.auctions
     where post_auction_until is not null and post_auction_closed_at is null and post_auction_until <= now()
       and status::text = 'reserve_not_met'
  loop
    if public.post_auction_close(r.id, 'expired') then
      v_closed := v_closed + 1;
    end if;
  end loop;

  return jsonb_build_object('reminded', v_reminded, 'expired', v_expired, 'lapsed', v_lapsed, 'closed', v_closed);
end $$;
revoke all on function public.post_auction_tick() from public, anon, authenticated;
grant execute on function public.post_auction_tick() to service_role;

select cron.schedule('post-auction-tick', '*/15 * * * *', $$select public.post_auction_tick()$$);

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
      'post_auction_turn_ended', 'post_auction_closed'];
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
    else false
  end;
$$;
