-- =============================================================================
-- 0050: Close account (Terms 19, Privacy Policy 6 and 8).
--
-- A user can close their own account. Closing is refused while there are open
-- obligations; otherwise the personal data is removed and the rest is kept in
-- anonymous form (invoices and receipts 7 years, cancellation cases, legal
-- acceptances, bids and ended listings under a "deleted_xxxxxx" name).
--
-- - profiles.closed_at: when the account was closed.
-- - account_closures: one row per closure (user id and time, no personal data).
-- - account_closure_blockers(user): the reasons closing is refused right now.
-- - close_account(user): atomic anonymisation (including the sign-in), service role only. Returns the
--   listings it deleted and the ones it kept, so the app can remove the files.
-- - auction_private.rejection_category / rejected_at: a listing rejected for
--   suspected fraud or a failed fake-listing check is kept (with its files) for
--   12 months after the rejection, also after the account is closed. A daily job
--   (/api/account-closure/purge) removes it then.
--
-- Idempotent: safe to run more than once. Nothing is dropped.
-- =============================================================================

alter table public.profiles add column if not exists closed_at timestamptz;

create table if not exists public.account_closures (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null,
  closed_at  timestamptz not null default now()
);
create index if not exists account_closures_user_idx on public.account_closures (user_id);
alter table public.account_closures enable row level security;
revoke all on public.account_closures from anon, authenticated;
grant all on public.account_closures to service_role;

alter table public.auction_private add column if not exists rejection_category text;
alter table public.auction_private add column if not exists rejected_at timestamptz;
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.auction_private'::regclass
                  and conname = 'auction_private_rejection_category_check') then
    alter table public.auction_private add constraint auction_private_rejection_category_check
      check (rejection_category is null or rejection_category in ('standard', 'fraud_suspected'));
  end if;
end $$;
-- Listings rejected before this migration: the date is not known exactly, use the last update.
update public.auction_private ap
   set rejected_at = a.updated_at
  from public.auctions a
 where a.id = ap.auction_id and a.status = 'rejected' and ap.rejected_at is null;
create index if not exists auction_private_fraud_retention_idx
  on public.auction_private (rejected_at) where rejection_category = 'fraud_suspected';

-- -----------------------------------------------------------------------------
-- The reasons closing is refused right now (empty array = can close).
-- -----------------------------------------------------------------------------
create or replace function public.account_closure_blockers(p_user uuid)
returns text[] language plpgsql stable security definer set search_path = public as $$
declare
  v_out text[] := '{}';
  v_p   public.profiles%rowtype;
begin
  select * into v_p from public.profiles where id = p_user;
  if not found or v_p.closed_at is not null then
    return array['not_found'];
  end if;

  if v_p.role = 'admin' then
    v_out := array_append(v_out, 'admin');
  end if;

  -- 1. Active listings (seller) and live bids (bidder).
  if exists (
    select 1 from public.auctions a
     where a.seller_id = p_user
       and (a.status in ('upcoming', 'live')
            or (a.post_auction_until is not null and a.post_auction_closed_at is null)
            or (a.status in ('ended', 'sold') and a.leading_bidder_id is not null
                and not exists (select 1 from public.buyer_payments bp where bp.auction_id = a.id)))
  ) then
    v_out := array_append(v_out, 'active_listing');
  end if;

  if exists (
    select 1 from public.bid_holds h
      join public.auctions a on a.id = h.auction_id
     where h.user_id = p_user and h.status in ('pending', 'authorized')
       and a.status in ('upcoming', 'live')
  ) or exists (
    select 1 from public.auctions a
     where a.leading_bidder_id = p_user
       and (a.status = 'live'
            or (a.status in ('ended', 'sold')
                and not exists (select 1 from public.buyer_payments bp where bp.auction_id = a.id)))
  ) or exists (
    select 1 from public.post_auction_turns t
      join public.auctions a on a.id = t.auction_id
     where t.bidder_id = p_user and t.status in ('waiting', 'active')
       and a.post_auction_until is not null and a.post_auction_closed_at is null
  ) then
    v_out := array_append(v_out, 'active_bid');
  end if;

  -- 2. Buyer-fee payments that are not settled, and open transactions: until "Sale
  --    completed" is marked or 60 days after the buyer fee was paid, whichever is first.
  if exists (
    select 1 from public.buyer_payments bp
     where (bp.winner_id = p_user or bp.seller_id = p_user)
       and bp.status in ('pending', 'action_required', 'failed')
  ) then
    v_out := array_append(v_out, 'payment_pending');
  end if;
  if exists (
    select 1 from public.buyer_payments bp
     where (bp.winner_id = p_user or bp.seller_id = p_user)
       and bp.status = 'paid' and bp.sale_completed_at is null
       and coalesce(bp.paid_at, bp.created_at) + interval '60 days' > now()
  ) then
    v_out := array_append(v_out, 'open_transaction');
  end if;

  -- 3. Unpaid cancellation fee.
  if exists (
    select 1 from public.cancellation_cases c
     where c.seller_id = p_user and c.status in ('draft', 'invoiced')
  ) then
    v_out := array_append(v_out, 'cancellation_fee');
  end if;

  -- 4. An admin block (closing must not be a way around a suspension, Terms 3).
  if v_p.bidding_blocked_at is not null or v_p.selling_blocked_at is not null
     or v_p.messaging_blocked_at is not null then
    v_out := array_append(v_out, 'blocked');
  end if;

  return v_out;
end $$;
revoke all on function public.account_closure_blockers(uuid) from public, anon, authenticated;
grant execute on function public.account_closure_blockers(uuid) to service_role;

-- -----------------------------------------------------------------------------
-- Close the account: remove personal data, keep what must be kept in anonymous form.
-- Returns { deleted_auction_ids: [...], retained_auction_ids: [...] }.
-- The app then deletes the files, the Stripe customer and bans the sign-in.
-- -----------------------------------------------------------------------------
create or replace function public.close_account(p_user uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_blockers text[];
  v_deleted  uuid[];
  v_retained uuid[];
  v_name     text;
begin
  v_blockers := public.account_closure_blockers(p_user);
  if array_length(v_blockers, 1) is not null then
    raise exception 'account_closure_blocked: %', array_to_string(v_blockers, ',');
  end if;

  -- Drafts and rejected listings are deleted, except those rejected for suspected
  -- fraud or a failed fake-listing check: those stay (with files) for 12 months.
  select coalesce(array_agg(a.id), '{}') into v_retained
    from public.auctions a
    join public.auction_private ap on ap.auction_id = a.id
   where a.seller_id = p_user and a.status = 'rejected'
     and ap.rejection_category = 'fraud_suspected';

  select coalesce(array_agg(a.id), '{}') into v_deleted
    from public.auctions a
   where a.seller_id = p_user and a.status in ('draft', 'rejected')
     and not (a.id = any (v_retained))
     and not exists (select 1 from public.bids b where b.auction_id = a.id)
     and not exists (select 1 from public.buyer_payments bp where bp.auction_id = a.id);

  delete from public.auctions where id = any (v_deleted);

  -- Personal data that is not kept.
  delete from public.watchlist where user_id = p_user;
  delete from public.notifications where user_id = p_user;
  delete from public.support_chats where user_id = p_user;
  delete from public.support_threads where user_id = p_user;
  delete from public.shared_phones where user_id = p_user;
  delete from public.business_profiles where user_id = p_user;

  v_name := 'deleted_' || substr(md5(p_user::text), 1, 8);
  update public.profiles
     set full_name = null,
         username = v_name,
         country = null,
         phone = null,
         stripe_customer_id = null,
         is_verified_bidder = false,
         identity_status = 'none',
         identity_verified_name = null,
         identity_document_country = null,
         identity_verified_at = null,
         identity_session_id = null,
         identity_selfie_consent_at = null,
         closed_at = now()
   where id = p_user;

  insert into public.account_closures (user_id) values (p_user);

  -- Sign-in: the address becomes unusable (and free to register again), every session
  -- ends and the account is banned. The auth user itself stays, because the kept
  -- records point at the profile.
  delete from auth.sessions where user_id = p_user;
  delete from auth.identities where user_id = p_user;
  update auth.users
     set email = 'deleted+' || p_user::text || '@invalid',
         phone = null,
         raw_user_meta_data = '{}'::jsonb,
         raw_app_meta_data = '{}'::jsonb,
         encrypted_password = md5(random()::text || clock_timestamp()::text),
         banned_until = now() + interval '100 years'
   where id = p_user;

  return jsonb_build_object('deleted_auction_ids', to_jsonb(v_deleted),
                            'retained_auction_ids', to_jsonb(v_retained));
end $$;
revoke all on function public.close_account(uuid) from public, anon, authenticated;
grant execute on function public.close_account(uuid) to service_role;

-- -----------------------------------------------------------------------------
-- 12 months after the rejection, retained fraud-rejected listings of closed accounts
-- are removed (the app deletes the files and the rows).
-- -----------------------------------------------------------------------------
select cron.schedule('purge-closed-account-listings', '53 4 * * *', $$select public.call_app_job('/api/account-closure/purge')$$);
