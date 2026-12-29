-- 0038: sold prices and final bids only for signed-in members (DECISIONS.md point 9).
-- Ended auctions stay public, but their amounts must never reach a signed-out visitor
-- (the anon role): not through the API, not through Realtime.
--
-- 1. anon reads only upcoming and live auctions. Closed auctions (ended, sold, reserve
--    not met, withdrawn) are invisible to anon, so the API and Realtime never send their
--    rows (current_bid included) to signed-out visitors. The site renders closed
--    auctions for signed-out visitors on the server, without any amounts.
--    Signed-in members (authenticated) keep the earlier rule.
-- 2. get_bid_history returns no amounts to anon for closed auctions (usernames and times
--    stay). Bids of closed auctions are invisible to anon through the bids table already,
--    because its policy checks the auction, which anon can no longer see.
-- 3. search_suggestions offers makes and models of every public listing again (0037 had
--    limited it to upcoming and live while Past results was hidden). It returns only
--    names and counts, so it runs with definer rights to include closed listings for
--    signed-out visitors too.
--
-- Safe to run more than once; no data changes.

drop policy if exists "public auctions are visible" on public.auctions;
create policy "public auctions are visible" on public.auctions for select to authenticated
  using (
    (status::text not in ('draft', 'rejected') and not withdrawn_before_review)
    or seller_id = auth.uid()
    or public.is_admin()
  );

drop policy if exists "signed-out visitors see upcoming and live auctions" on public.auctions;
create policy "signed-out visitors see upcoming and live auctions" on public.auctions for select to anon
  using (status::text in ('upcoming', 'live') and not withdrawn_before_review);

-- (0058 changes what this returns; the old one is dropped first so this file can still be run again.)
drop function if exists public.get_bid_history(uuid, integer);
create or replace function public.get_bid_history(p_auction_id uuid, p_limit integer default 50)
returns table (id uuid, amount integer, created_at timestamptz, bidder_id uuid, username text, country public.baltic_country)
language sql stable security definer set search_path = public as $$
  select b.id,
         case
           when auth.uid() is null and a.status::text not in ('upcoming', 'live') then null
           else b.amount
         end,
         b.created_at, b.bidder_id, p.username, p.country
    from public.bids b
    join public.auctions a on a.id = b.auction_id and a.status <> 'draft'
    join public.profiles p on p.id = b.bidder_id
   where b.auction_id = p_auction_id
   order by b.created_at desc
   limit least(coalesce(p_limit, 50), 200);
$$;
grant execute on function public.get_bid_history(uuid, integer) to anon, authenticated;

create or replace function public.search_suggestions(p_query text, p_limit int default 6)
returns table (label text, make text, model text, variant text, listing_count bigint)
language plpgsql stable security definer set search_path = public, extensions as $$
#variable_conflict use_column
declare
  v_words text[] := public.search_query_words(p_query);
  v_where text := '';
  v_w     text;
begin
  if cardinality(v_words) = 0 or length(btrim(coalesce(p_query, ''))) < 2 then
    return;
  end if;
  foreach v_w in array v_words loop
    continue when public.search_is_year(v_w);
    v_where := v_where || ' and ' || public.search_word_condition(v_w, 'g.normalized');
  end loop;

  return query execute format(
    'with base as (
       select a.make, a.model, a.variant,
              public.search_compact(a.make) as k_make,
              public.search_compact(a.model) as k_model,
              public.search_compact(a.variant) as k_variant
         from public.auctions a
        where a.status::text not in (''draft'', ''rejected'') and not a.withdrawn_before_review
     ),
     g as (
       -- "RS 6" and "RS6" count as one; the most used spelling is shown.
       select mode() within group (order by b.make) as label,
              mode() within group (order by b.make) as make,
              null::text as model, null::text as variant, count(*) as n, 0 as kind
         from base b group by b.k_make
       union all
       select mode() within group (order by concat_ws('' '', b.make, b.model, b.variant)),
              mode() within group (order by b.make),
              mode() within group (order by b.model),
              mode() within group (order by b.variant),
              count(*), 1
         from base b group by b.k_make, b.k_model, b.k_variant
     )
     select g.label, g.make, g.model, g.variant, g.n
       from (select g.*, public.search_normalize(g.label) as normalized from g) g
      where true %1$s
      order by g.kind, g.n desc, g.label
      limit %2$s',
    v_where, least(greatest(coalesce(p_limit, 6), 1), 10));
end $$;

grant execute on function public.search_suggestions(text, int) to anon, authenticated;
