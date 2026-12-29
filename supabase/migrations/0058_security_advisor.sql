-- =============================================================================
-- 0058: Supabase Security Advisor findings (DECISIONS.md point 55).
--
-- A) Every function in `public` has an explicit search_path (function_search_path_mutable). Functions that had one
--    without pg_temp get pg_temp added at the end (without it the session's temporary schema is searched FIRST).
-- B) What the API roles (anon, authenticated) may call through /rest/v1/rpc:
--    - trigger functions: nobody (a trigger does not need EXECUTE on its function to run);
--    - server and cron functions: only service_role (pg_cron runs as the database owner and is not affected);
--    - for signed-out visitors only get_bid_history, search_suggestions and is_admin (the last one is used by
--      the row-level-security policies);
--    - for signed-in members only the functions below, each of which checks auth.uid() itself.
--    conversation_state and post_auction_turn_started did not check who asks: now they do. conversation_read_only_at is
--      an inner helper: service_role only. get_bid_history no longer returns the bidder's user id (is_mine says
--      "this is you" instead).
-- C) public.security_audit(): the same checks as the Advisor, runnable by service_role (and in CI). Empty = clean.
--
-- Idempotent: safe to run more than once. Nothing is dropped except get_bid_history's old return type, which is replaced.
-- =============================================================================

-- A) search_path -------------------------------------------------------------
do $$
declare r record;
begin
  -- no search_path at all
  for r in
    select p.oid::regprocedure as sig
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
       and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')
  loop
    execute format('alter function %s set search_path = public, pg_temp', r.sig);
  end loop;
  -- a search_path without pg_temp: keep the schemas, add pg_temp last
  for r in
    select p.oid::regprocedure as sig, substring(c from 13) as path
      from pg_proc p, unnest(p.proconfig) c
     where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
       and c like 'search_path=%' and c !~ 'pg_temp'
  loop
    execute format('alter function %s set search_path = %s, pg_temp', r.sig, r.path);
  end loop;
end $$;

-- B) who may call what -------------------------------------------------------
-- Trigger functions: not callable through the API at all.
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.prokind = 'f' and p.prosecdef and p.prorettype = 'trigger'::regtype
  loop
    execute format('revoke all on function %s from public, anon, authenticated', r.sig);
  end loop;
end $$;

-- Server and cron only.
revoke all on function public.advance_auction_states() from public, anon, authenticated;
grant execute on function public.advance_auction_states() to service_role;
revoke all on function public.conversation_read_only_at(uuid) from public, anon, authenticated;
grant execute on function public.conversation_read_only_at(uuid) to service_role;

-- A conversation's state is for its two parties (the server, with no signed-in member, sees every conversation).
create or replace function public.conversation_state(p_conversation uuid)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_conv public.conversations;
  v_auction public.auctions;
  v_payment text;
  v_read_only timestamptz;
begin
  select * into v_conv from public.conversations where id = p_conversation;
  if not found then
    return null;
  end if;
  if auth.uid() is not null and v_conv.buyer_id <> auth.uid() and v_conv.seller_id <> auth.uid() then
    return null;
  end if;
  select * into v_auction from public.auctions where id = v_conv.auction_id;

  if v_conv.buyer_payment_id is not null then
    select status into v_payment from public.buyer_payments where id = v_conv.buyer_payment_id;
    v_read_only := public.conversation_read_only_at(p_conversation);
    return jsonb_build_object(
      'phase', 'sale',
      'writable', v_conv.status = 'open' and v_payment = 'paid' and (v_read_only is null or v_read_only > now()),
      'reason', case when v_conv.status <> 'open' then 'CONVERSATION_CLOSED_BY_BIDDR'
                     when v_payment is distinct from 'paid' then 'CONVERSATION_CLOSED'
                     when v_read_only <= now() then 'CONVERSATION_READ_ONLY' end,
      'read_only_at', v_read_only);
  end if;

  if v_conv.status <> 'open' then
    return jsonb_build_object('phase', 'pre_sale', 'writable', false, 'reason', 'CONVERSATION_CLOSED_BY_BIDDR');
  end if;
  if v_auction.status in ('upcoming', 'live') and v_auction.ends_at > now() then
    return jsonb_build_object('phase', 'pre_sale', 'writable', true, 'reason', null);
  end if;
  if exists (select 1 from public.buyer_payments
              where auction_id = v_conv.auction_id and winner_id = v_conv.buyer_id
                and status in ('pending', 'action_required', 'failed')) then
    return jsonb_build_object('phase', 'pre_sale', 'writable', true, 'reason', null);
  end if;
  return jsonb_build_object('phase', 'pre_sale', 'writable', false, 'reason', 'AUCTION_ENDED');
end $$;

-- Whether a bidder's turn has started: used by the row-level-security policy on offers. It tells only the bidder
-- themselves and the seller of that auction (the server, with no signed-in member, may ask about anyone).
create or replace function public.post_auction_turn_started(p_auction uuid, p_bidder uuid)
returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.post_auction_turns
                  where auction_id = p_auction and bidder_id = p_bidder and status <> 'waiting')
     and (auth.uid() is null or auth.uid() = p_bidder or public.post_auction_is_seller(p_auction));
$$;

-- The bid history without the bidder's user id (it links to the profile): is_mine marks the signed-in member's own bids.
drop function if exists public.get_bid_history(uuid, integer);
create function public.get_bid_history(p_auction_id uuid, p_limit integer default 50)
returns table (id uuid, amount integer, created_at timestamptz, is_mine boolean, username text, country public.baltic_country)
language sql stable security definer set search_path = public, pg_temp as $$
  select b.id,
         case
           when auth.uid() is null and a.status::text not in ('upcoming', 'live') then null
           else b.amount
         end,
         b.created_at, (auth.uid() is not null and b.bidder_id = auth.uid()), p.username, p.country
    from public.bids b
    join public.auctions a on a.id = b.auction_id and a.status <> 'draft'
    join public.profiles p on p.id = b.bidder_id
   where b.auction_id = p_auction_id
   order by b.created_at desc
   limit least(coalesce(p_limit, 50), 200);
$$;
revoke all on function public.get_bid_history(uuid, integer) from public;
grant execute on function public.get_bid_history(uuid, integer) to anon, authenticated, service_role;

-- C) the audit ---------------------------------------------------------------
-- Rows = problems. Adding a function that anon or authenticated may call means adding it to a list here on purpose.
create or replace function public.security_audit()
returns table (problem text, function_name text)
language sql stable set search_path = pg_catalog, pg_temp as $$
  with f as (
    select p.oid, p.proname, p.prosecdef as definer, (p.prorettype = 'trigger'::regtype) as is_trigger,
           coalesce(p.proconfig, '{}') as cfg
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  )
  select 'no search_path'::text, proname::text from f
   where not exists (select 1 from unnest(cfg) c where c like 'search_path=%')
  union all
  select 'search_path without pg_temp', proname from f
   where exists (select 1 from unnest(cfg) c where c like 'search_path=%') and not exists (select 1 from unnest(cfg) c where c like 'search_path=%pg_temp%')
  union all
  select 'trigger function callable through the API', proname from f
   where definer and is_trigger
     and (has_function_privilege('anon', oid, 'execute') or has_function_privilege('authenticated', oid, 'execute'))
  union all
  select 'security definer function callable by anon (not on the list)', proname from f
   where definer and has_function_privilege('anon', oid, 'execute')
     and proname <> all (array['get_bid_history', 'search_suggestions', 'is_admin'])
  union all
  select 'security definer function callable by signed-in members (not on the list)', proname from f
   where definer and has_function_privilege('authenticated', oid, 'execute')
     and proname <> all (array[
       'get_bid_history', 'search_suggestions', 'is_admin',
       'accept_bidding_terms', 'accept_legal', 'acknowledge_withdrawal', 'bidder_status', 'conversation_shared_phones',
       'conversation_state', 'is_conversation_party', 'legal_status', 'mark_conversation_read', 'place_bid',
       'post_auction_accept', 'post_auction_decline', 'post_auction_is_seller', 'post_auction_next_bidder',
       'post_auction_offer', 'post_auction_turn_started', 'propose_viewing', 'report_conversation', 'respond_viewing',
       'seller_inspection_decision', 'seller_request_withdrawal', 'seller_withdraw', 'send_message', 'share_phone',
       'start_conversation'])
  order by 1, 2;
$$;
revoke all on function public.security_audit() from public, anon, authenticated;
grant execute on function public.security_audit() to service_role;
