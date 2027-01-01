-- =============================================================================
-- Biddr: production database setup (GENERATED FILE: do not edit below the two settings).
-- Built by scripts/build-production-setup.sh from every file in supabase/migrations, in order.
-- Creates tables, row-level security, grants, functions, triggers, storage buckets and the pg_cron jobs.
-- Contains NO demo or test data. Safe to run more than once (every migration is idempotent).
--
-- BEFORE YOU RUN IT, edit the two values in STEP 1 and run the whole file in the Supabase SQL Editor of the
-- PRODUCTION project (Database -> Extensions: pg_cron, pg_net and vault are on by default in new projects).
-- See docs/ENVIRONMENTS.md.
-- =============================================================================

-- STEP 1: the two settings the scheduled jobs read (Supabase Vault). Set once per project.
--   * biddr_site_url    the address of the site this database belongs to (production: https://biddr.org)
--   * biddr_cron_secret the same value as CRON_SECRET in Vercel for this environment
-- Until both exist, the scheduled jobs do nothing. Edit the two values, then leave the rest as it is.
do $$
declare
  v_site_url    constant text := 'https://biddr.org';
  v_cron_secret constant text := 'REPLACE-WITH-THE-CRON_SECRET-FROM-VERCEL';
begin
  if v_cron_secret like 'REPLACE-%' then
    raise exception 'Edit STEP 1 at the top of this file first: put the real CRON_SECRET in v_cron_secret.';
  end if;
  if not exists (select 1 from vault.secrets where name = 'biddr_site_url') then
    perform vault.create_secret(v_site_url, 'biddr_site_url', 'The address of this Biddr site');
  end if;
  if not exists (select 1 from vault.secrets where name = 'biddr_cron_secret') then
    perform vault.create_secret(v_cron_secret, 'biddr_cron_secret', 'Bearer secret for the scheduled jobs (CRON_SECRET)');
  end if;
end $$;


-- =============================================================================
-- Migration: 0001_init.sql
-- =============================================================================
-- =============================================================================
-- Biddr: initial schema
-- Re-runnable: running every migration again in order (0001, 0002, …) leaves the
-- database as it was. Don't re-run this file on its own on a live database: it
-- re-creates the first versions of functions and policies that later
-- migrations replaced.
-- Money is stored as whole euros (integer). Stripe amounts = euros * 100.
-- All auction-critical logic lives here; the client is never trusted.
-- =============================================================================

create extension if not exists pgcrypto;
create extension if not exists pg_cron;

-- -----------------------------------------------------------------------------
-- Enums
-- -----------------------------------------------------------------------------
do $$ begin create type public.user_role        as enum ('user', 'seller', 'admin'); exception when duplicate_object then null; end $$;
do $$ begin create type public.baltic_country   as enum ('EE', 'LV', 'LT'); exception when duplicate_object then null; end $$;
do $$ begin create type public.condition_type   as enum ('clean', 'restored_accident'); exception when duplicate_object then null; end $$;
do $$ begin create type public.auction_status   as enum ('draft', 'upcoming', 'live', 'ended', 'sold', 'reserve_not_met'); exception when duplicate_object then null; end $$;
do $$ begin create type public.hold_status      as enum ('pending', 'authorized', 'released', 'captured', 'failed'); exception when duplicate_object then null; end $$;
do $$ begin create type public.inspection_city  as enum ('Tallinn', 'Riga', 'Vilnius'); exception when duplicate_object then null; end $$;

-- -----------------------------------------------------------------------------
-- profiles
-- Sensitive columns (phone, stripe_customer_id) are hidden with column grants.
-- -----------------------------------------------------------------------------
create table if not exists public.profiles (
  id                  uuid primary key references auth.users (id) on delete cascade,
  full_name           text check (char_length(full_name) <= 120),
  username            text unique check (username ~ '^[a-zA-Z0-9_]{3,24}$'),
  country             public.baltic_country,
  phone               text check (char_length(phone) <= 32),
  stripe_customer_id  text unique,
  is_verified_bidder  boolean not null default false,
  role                public.user_role not null default 'user',
  created_at          timestamptz not null default now()
);

-- Create a profile automatically on sign-up.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, new.raw_user_meta_data ->> 'full_name');
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;

-- -----------------------------------------------------------------------------
-- auctions
-- reserve_price is NOT stored here: anything in this table is readable by
-- everyone (REST + Realtime). The public only sees has_reserve / reserve_met.
-- -----------------------------------------------------------------------------
create table if not exists public.auctions (
  id                      uuid primary key default gen_random_uuid(),
  seller_id               uuid not null references public.profiles (id),
  title                   text not null check (char_length(title) between 5 and 140),
  make                    text not null,
  model                   text not null,
  year                    smallint not null check (year between 1950 and 2100),
  vin                     text not null check (vin ~ '^[A-HJ-NPR-Z0-9]{17}$'),
  mileage_km              integer not null check (mileage_km >= 0),
  engine                  text,
  transmission            text,
  drivetrain              text,
  exterior_color          text,
  location_city           text not null,
  location_country        public.baltic_country not null,
  condition_type          public.condition_type not null default 'clean',
  damage_history_summary  text,
  inspection_partner_name text,
  inspection_report_url   text,
  inspection_date         date,
  inspection_highlights   jsonb not null default '[]'::jsonb,  -- string[]
  before_photos_urls      jsonb not null default '[]'::jsonb,  -- string[]
  gallery_urls            jsonb not null default '{"exterior":[],"interior":[],"mechanical":[]}'::jsonb,
  video_url               text,
  starting_bid            integer not null check (starting_bid > 0),
  has_reserve             boolean not null default false,
  reserve_met             boolean not null default false,
  current_bid             integer check (current_bid > 0),
  leading_bidder_id       uuid references public.profiles (id),
  bid_count               integer not null default 0,
  min_bid_increment       integer not null default 250 check (min_bid_increment > 0),
  starts_at               timestamptz,
  ends_at                 timestamptz,
  status                  public.auction_status not null default 'draft',
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  constraint restored_needs_inspection check (
    condition_type = 'clean'
    or status in ('draft')
    or (inspection_partner_name is not null and inspection_report_url is not null)
  ),
  constraint schedule_valid check (
    status = 'draft' or (starts_at is not null and ends_at is not null and ends_at > starts_at)
  )
);

create index if not exists auctions_status_ends_idx on public.auctions (status, ends_at);
create index if not exists auctions_make_idx        on public.auctions (lower(make));
create index if not exists auctions_country_idx     on public.auctions (location_country);
create index if not exists auctions_seller_idx      on public.auctions (seller_id);

-- Private, admin-only data per auction.
create table if not exists public.auction_private (
  auction_id      uuid primary key references public.auctions (id) on delete cascade,
  reserve_price   integer check (reserve_price > 0),
  admin_notes     text,
  inspection_city public.inspection_city   -- requested partner inspection location
);

-- -----------------------------------------------------------------------------
-- bid_holds: one Stripe manual-capture authorization per (auction, user)
-- -----------------------------------------------------------------------------
create table if not exists public.bid_holds (
  id                        uuid primary key default gen_random_uuid(),
  auction_id                uuid not null references public.auctions (id) on delete cascade,
  user_id                   uuid not null references public.profiles (id) on delete cascade,
  stripe_payment_intent_id  text not null unique,
  amount                    integer not null,           -- euros
  status                    public.hold_status not null default 'pending',
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now()
);

create unique index if not exists bid_holds_one_active
  on public.bid_holds (auction_id, user_id)
  where status in ('pending', 'authorized');

-- -----------------------------------------------------------------------------
-- bids (insert only through place_bid)
-- -----------------------------------------------------------------------------
create table if not exists public.bids (
  id                        uuid primary key default gen_random_uuid(),
  auction_id                uuid not null references public.auctions (id) on delete cascade,
  bidder_id                 uuid not null references public.profiles (id),
  amount                    integer not null check (amount > 0),
  stripe_payment_intent_id  text,   -- the hold that backed this bid
  created_at                timestamptz not null default now()
);

create index if not exists bids_auction_created_idx on public.bids (auction_id, created_at desc);
create index if not exists bids_bidder_idx          on public.bids (bidder_id);

-- -----------------------------------------------------------------------------
-- comments
-- -----------------------------------------------------------------------------
create table if not exists public.comments (
  id              uuid primary key default gen_random_uuid(),
  auction_id      uuid not null references public.auctions (id) on delete cascade,
  user_id         uuid not null references public.profiles (id) on delete cascade,
  parent_id       uuid references public.comments (id) on delete cascade,
  content         text not null check (char_length(btrim(content)) between 1 and 2000),
  is_seller_reply boolean not null default false,
  created_at      timestamptz not null default now()
);

create index if not exists comments_auction_idx on public.comments (auction_id, created_at);

-- is_seller_reply is decided by the database, never by the client.
create or replace function public.comments_set_flags()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.user_id := auth.uid();
  new.is_seller_reply := exists (
    select 1 from public.auctions a where a.id = new.auction_id and a.seller_id = new.user_id
  ) or public.is_admin();
  if new.parent_id is not null and not exists (
    select 1 from public.comments c where c.id = new.parent_id and c.auction_id = new.auction_id
  ) then
    raise exception 'INVALID_PARENT' using errcode = 'P0001';
  end if;
  new.created_at := now();
  return new;
end $$;

drop trigger if exists comments_before_insert on public.comments;
create trigger comments_before_insert
  before insert on public.comments
  for each row execute function public.comments_set_flags();

-- updated_at helper
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;

drop trigger if exists auctions_touch on public.auctions;
create trigger auctions_touch  before update on public.auctions  for each row execute function public.touch_updated_at();
drop trigger if exists bid_holds_touch on public.bid_holds;
create trigger bid_holds_touch before update on public.bid_holds for each row execute function public.touch_updated_at();

-- =============================================================================
-- Column-level privileges
-- =============================================================================
revoke all on public.profiles from anon, authenticated;
grant select (id, username, country, role, is_verified_bidder, created_at)
  on public.profiles to anon, authenticated;
grant update (full_name, username, country, phone) on public.profiles to authenticated;

revoke all on public.bids from anon, authenticated;
grant select (id, auction_id, bidder_id, amount, created_at) on public.bids to anon, authenticated;

revoke all on public.auction_private from anon, authenticated;
grant select, insert, update on public.auction_private to authenticated;  -- narrowed by RLS

revoke all on public.bid_holds from anon, authenticated;
grant select (id, auction_id, user_id, amount, status, created_at) on public.bid_holds to authenticated;

-- Sellers may only write descriptive columns; money/state columns are server-owned.
revoke all on public.auctions from anon, authenticated;
grant select on public.auctions to anon, authenticated;
grant insert (seller_id, title, make, model, year, vin, mileage_km, engine, transmission, drivetrain,
              exterior_color, location_city, location_country, condition_type, damage_history_summary,
              before_photos_urls, gallery_urls, video_url, starting_bid)
  on public.auctions to authenticated;
grant update (title, engine, transmission, drivetrain, exterior_color, damage_history_summary,
              before_photos_urls, gallery_urls, video_url)
  on public.auctions to authenticated;

grant select on public.comments to anon, authenticated;
grant insert (auction_id, parent_id, content) on public.comments to authenticated;

-- =============================================================================
-- Row Level Security
-- =============================================================================
alter table public.profiles        enable row level security;
alter table public.auctions        enable row level security;
alter table public.auction_private enable row level security;
alter table public.bid_holds       enable row level security;
alter table public.bids            enable row level security;
alter table public.comments        enable row level security;

-- profiles
drop policy if exists "profiles are public" on public.profiles;
create policy "profiles are public" on public.profiles for select using (true);
drop policy if exists "users update own profile" on public.profiles;
create policy "users update own profile" on public.profiles for update
  using (id = auth.uid()) with check (id = auth.uid());

-- auctions
drop policy if exists "public auctions are visible" on public.auctions;
create policy "public auctions are visible" on public.auctions for select
  using (status <> 'draft' or seller_id = auth.uid() or public.is_admin());
drop policy if exists "sellers submit drafts" on public.auctions;
create policy "sellers submit drafts" on public.auctions for insert
  with check (seller_id = auth.uid() and status = 'draft');
drop policy if exists "sellers edit own drafts" on public.auctions;
create policy "sellers edit own drafts" on public.auctions for update
  using (seller_id = auth.uid() and status = 'draft')
  with check (seller_id = auth.uid() and status = 'draft');
drop policy if exists "admins manage auctions" on public.auctions;
create policy "admins manage auctions" on public.auctions for all
  using (public.is_admin()) with check (public.is_admin());

-- auction_private: admins only (sellers set their reserve via the admin flow)
drop policy if exists "admins manage private auction data" on public.auction_private;
create policy "admins manage private auction data" on public.auction_private for all
  using (public.is_admin()) with check (public.is_admin());

-- bid_holds: users see their own; writes only via service role (Stripe routes)
drop policy if exists "users read own holds" on public.bid_holds;
create policy "users read own holds" on public.bid_holds for select using (user_id = auth.uid());

-- bids: readable by all, no direct writes
drop policy if exists "bids are public" on public.bids;
create policy "bids are public" on public.bids for select using (
  exists (select 1 from public.auctions a where a.id = auction_id and a.status <> 'draft')
);

-- comments
drop policy if exists "comments are public" on public.comments;
create policy "comments are public" on public.comments for select using (true);
drop policy if exists "signed-in users comment" on public.comments;
create policy "signed-in users comment" on public.comments for insert to authenticated
  with check (
    exists (select 1 from public.auctions a
            where a.id = auction_id and a.status in ('upcoming', 'live', 'ended', 'sold', 'reserve_not_met'))
  );
drop policy if exists "admins delete comments" on public.comments;
create policy "admins delete comments" on public.comments for delete using (public.is_admin());

-- =============================================================================
-- RPC: server clock (clients compute an offset; timers are display-only)
-- =============================================================================
create or replace function public.server_time()
returns timestamptz language sql stable as $$ select now() $$;
grant execute on function public.server_time() to anon, authenticated;

-- =============================================================================
-- Buyer's premium: 5%, min €350, max €3,500
-- =============================================================================
create or replace function public.buyers_premium(p_amount integer)
returns integer language sql immutable as $$
  select least(3500, greatest(350, round(p_amount * 0.05)::integer));
$$;
grant execute on function public.buyers_premium(integer) to anon, authenticated;

-- =============================================================================
-- RPC: place_bid
-- Atomic: the auction row is locked FOR UPDATE, so concurrent bids serialize.
-- Error messages are stable codes the client maps to copy.
-- =============================================================================
create or replace function public.place_bid(p_auction_id uuid, p_amount integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid       uuid := auth.uid();
  v_profile   public.profiles%rowtype;
  v_auction   public.auctions%rowtype;
  v_hold      public.bid_holds%rowtype;
  v_min_next  integer;
  v_reserve   integer;
  v_extended  boolean := false;
  v_bid_id    uuid;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'P0001';
  end if;

  if p_amount is null or p_amount <= 0 or p_amount > 10000000 then
    raise exception 'INVALID_AMOUNT' using errcode = 'P0001';
  end if;

  select * into v_profile from public.profiles where id = v_uid;
  if not found or not v_profile.is_verified_bidder then
    raise exception 'NOT_VERIFIED' using errcode = 'P0001';
  end if;

  -- Lock the auction row. Every other bid on this auction waits here.
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then
    raise exception 'AUCTION_NOT_FOUND' using errcode = 'P0001';
  end if;

  if v_auction.status <> 'live' or now() < v_auction.starts_at then
    raise exception 'AUCTION_NOT_LIVE' using errcode = 'P0001';
  end if;

  if now() >= v_auction.ends_at then
    raise exception 'AUCTION_ENDED' using errcode = 'P0001';
  end if;

  if v_auction.seller_id = v_uid then
    raise exception 'OWN_AUCTION' using errcode = 'P0001';
  end if;

  if v_auction.leading_bidder_id = v_uid then
    raise exception 'ALREADY_LEADING' using errcode = 'P0001';
  end if;

  select * into v_hold from public.bid_holds
   where auction_id = p_auction_id and user_id = v_uid and status = 'authorized'
   limit 1;
  if not found then
    raise exception 'HOLD_REQUIRED' using errcode = 'P0001';
  end if;

  v_min_next := case
    when v_auction.current_bid is null then v_auction.starting_bid
    else v_auction.current_bid + v_auction.min_bid_increment
  end;

  if p_amount < v_min_next then
    raise exception 'BID_TOO_LOW' using errcode = 'P0001', detail = v_min_next::text;
  end if;

  -- Anti-sniping: a bid in the final 2 minutes extends the end by 2 minutes.
  if v_auction.ends_at - now() <= interval '2 minutes' then
    v_auction.ends_at := v_auction.ends_at + interval '2 minutes';
    v_extended := true;
  end if;

  select reserve_price into v_reserve from public.auction_private where auction_id = p_auction_id;

  insert into public.bids (auction_id, bidder_id, amount, stripe_payment_intent_id)
  values (p_auction_id, v_uid, p_amount, v_hold.stripe_payment_intent_id)
  returning id into v_bid_id;

  -- This UPDATE is what Realtime broadcasts to every connected client.
  update public.auctions
     set current_bid       = p_amount,
         leading_bidder_id = v_uid,
         bid_count         = bid_count + 1,
         ends_at           = v_auction.ends_at,
         reserve_met       = (v_reserve is null or p_amount >= v_reserve)
   where id = p_auction_id;

  return jsonb_build_object(
    'bid_id',      v_bid_id,
    'current_bid', p_amount,
    'bid_count',   v_auction.bid_count + 1,
    'ends_at',     v_auction.ends_at,
    'extended',    v_extended,
    'min_next',    p_amount + v_auction.min_bid_increment
  );
end $$;

revoke all on function public.place_bid(uuid, integer) from public;
grant execute on function public.place_bid(uuid, integer) to authenticated;

-- =============================================================================
-- RPC: public bid history (usernames, never payment data)
-- =============================================================================
-- (0058 changes what this returns; the old one is dropped first so this file can still be run again.)
drop function if exists public.get_bid_history(uuid, integer);
create or replace function public.get_bid_history(p_auction_id uuid, p_limit integer default 50)
returns table (id uuid, amount integer, created_at timestamptz, bidder_id uuid, username text, country public.baltic_country)
language sql stable security definer set search_path = public as $$
  select b.id, b.amount, b.created_at, b.bidder_id, p.username, p.country
    from public.bids b
    join public.auctions a on a.id = b.auction_id and a.status <> 'draft'
    join public.profiles p on p.id = b.bidder_id
   where b.auction_id = p_auction_id
   order by b.created_at desc
   limit least(coalesce(p_limit, 50), 200);
$$;
grant execute on function public.get_bid_history(uuid, integer) to anon, authenticated;

-- =============================================================================
-- Scheduled state transitions (runs every minute via pg_cron).
-- place_bid already refuses bids after ends_at, so a late cron run is safe.
-- =============================================================================
create or replace function public.advance_auction_states()
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.auctions
     set status = 'live'
   where status = 'upcoming' and starts_at <= now();

  -- Lock each due row so a bid in flight finishes (and maybe extends) first.
  update public.auctions a
     set status = case
                    when a.bid_count = 0 then 'ended'::public.auction_status
                    when a.reserve_met   then 'sold'::public.auction_status
                    else 'reserve_not_met'::public.auction_status
                  end
    from (select id from public.auctions
           where status = 'live' and ends_at <= now()
           for update skip locked) due
   where a.id = due.id
     and a.ends_at <= now();
end $$;

select cron.schedule('advance-auction-states', '* * * * *', $$select public.advance_auction_states()$$);

-- =============================================================================
-- Realtime
-- auctions: bid/timer/status updates. comments: live Q&A.
-- bids is intentionally NOT published; clients refetch get_bid_history.
-- =============================================================================
do $$ begin if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'auctions') then alter publication supabase_realtime add table public.auctions; end if; end $$;
do $$ begin if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'comments') then alter publication supabase_realtime add table public.comments; end if; end $$;


-- =============================================================================
-- Migration: 0002_service_role_grants.sql
-- =============================================================================
-- =============================================================================
-- service_role privileges
-- Server code (getAdminSupabase) uses the service role. Make sure it can reach
-- every table, sequence and function in public, now and for objects created by
-- later migrations. Safe to run more than once.
-- (Already applied manually in production.)
-- =============================================================================

grant usage on schema public to service_role;

grant all     on all tables    in schema public to service_role;
grant all     on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

alter default privileges in schema public grant all     on tables    to service_role;
alter default privileges in schema public grant all     on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;


-- =============================================================================
-- Migration: 0003_sell.sql
-- =============================================================================
-- =============================================================================
-- Sell-your-car flow (/sell)
-- Idempotent: every statement can be run again in the SQL Editor without errors.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- auction_private: what the seller asked for. Stays admin-only (existing RLS);
-- the app writes it with the service role after the seller's own insert succeeds.
-- -----------------------------------------------------------------------------
alter table public.auction_private
  add column if not exists requested_reserve         integer check (requested_reserve > 0),
  add column if not exists inspection_preferred_dates text,
  add column if not exists contact_notes             text;

-- -----------------------------------------------------------------------------
-- auctions.variant, e.g. "Competition", "Touring"
-- -----------------------------------------------------------------------------
alter table public.auctions
  add column if not exists variant text check (char_length(variant) <= 60);

-- Column grants are additive and re-runnable.
grant insert (variant) on public.auctions to authenticated;
grant update (variant) on public.auctions to authenticated;

-- One open listing per VIN (drafts, scheduled and live auctions).
create unique index if not exists auctions_vin_open_uidx
  on public.auctions (upper(vin))
  where status in ('draft', 'upcoming', 'live');

-- -----------------------------------------------------------------------------
-- Storage: auction-photos bucket (public read)
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('auction-photos', 'auction-photos', true, 10485760, array['image/jpeg', 'image/webp', 'image/png'])
on conflict (id) do nothing;

-- Members write only inside their own folder: <user id>/<draft id>/<section>/<file>.
drop policy if exists "auction photos: owners upload" on storage.objects;
create policy "auction photos: owners upload" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'auction-photos' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "auction photos: owners delete" on storage.objects;
create policy "auction photos: owners delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'auction-photos' and (storage.foldername(name))[1] = auth.uid()::text);

-- The Storage API's remove() looks the object up before deleting it, so owners
-- also need SELECT on their own folder. Public read goes through the public
-- bucket URL and needs no policy.
drop policy if exists "auction photos: owners read own folder" on storage.objects;
create policy "auction photos: owners read own folder" on storage.objects
  for select to authenticated
  using (bucket_id = 'auction-photos' and (storage.foldername(name))[1] = auth.uid()::text);


-- =============================================================================
-- Migration: 0004_admin.sql
-- =============================================================================
-- =============================================================================
-- Admin panel (/admin)
-- Idempotent: safe to run more than once in the SQL Editor. Drops no tables,
-- columns or data.
--
-- The SQL Editor runs this whole file in one transaction, and Postgres won't let
-- a transaction use an enum value it just added. Everything below that mentions
-- 'rejected' or 'withdrawn' therefore compares status::text, or sits inside a
-- plpgsql body (checked only when the function runs).
-- =============================================================================

alter type public.auction_status add value if not exists 'rejected';
alter type public.auction_status add value if not exists 'withdrawn';

-- -----------------------------------------------------------------------------
-- auction_private: why a listing was not accepted (shown to the seller)
-- -----------------------------------------------------------------------------
alter table public.auction_private add column if not exists rejection_reason text
  check (char_length(rejection_reason) <= 1000);

-- -----------------------------------------------------------------------------
-- Constraints: a rejected listing may lack a schedule and an inspection, like a draft.
-- -----------------------------------------------------------------------------
-- 0013 retired this rule (inspections became optional) and added
-- auction_private.inspection_requested. When that column exists, 0013 has run:
-- don't bring the rule back, or re-running this file fails on accident-repaired
-- cars listed without an inspection.
alter table public.auctions drop constraint if exists restored_needs_inspection;
do $$ begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'auction_private'
                    and column_name = 'inspection_requested') then
    alter table public.auctions add constraint restored_needs_inspection check (
      condition_type = 'clean'
      or status::text in ('draft', 'rejected')
      or (inspection_partner_name is not null and inspection_report_url is not null)
    );
  end if;
end $$;

-- Added only when missing: 0015 widens it (withdrawn listings may lack a
-- schedule), and re-running this file must not narrow it back.
do $$ begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.auctions'::regclass and conname = 'schedule_valid') then
    alter table public.auctions add constraint schedule_valid check (
      status::text in ('draft', 'rejected')
      or (starts_at is not null and ends_at is not null and ends_at > starts_at)
    );
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- Visibility: drafts and rejected listings only for the seller and admins.
-- -----------------------------------------------------------------------------
drop policy if exists "public auctions are visible" on public.auctions;
create policy "public auctions are visible" on public.auctions for select
  using (
    status::text not in ('draft', 'rejected')
    or seller_id = auth.uid()
    or public.is_admin()
  );

-- -----------------------------------------------------------------------------
-- Audit log of every admin write. Service role only.
-- -----------------------------------------------------------------------------
create table if not exists public.admin_actions (
  id          uuid primary key default gen_random_uuid(),
  admin_id    uuid references public.profiles (id),
  auction_id  uuid references public.auctions (id) on delete set null,
  action      text not null,
  details     jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists admin_actions_auction_idx on public.admin_actions (auction_id, created_at desc);

alter table public.admin_actions enable row level security;
revoke all on public.admin_actions from anon, authenticated;
grant all on public.admin_actions to service_role;

-- -----------------------------------------------------------------------------
-- Storage: inspection-reports bucket (public read, PDFs only).
-- No browser policies: uploads use signed upload URLs created by an admin route.
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('inspection-reports', 'inspection-reports', true, 20971520, array['application/pdf'])
on conflict (id) do nothing;

-- -----------------------------------------------------------------------------
-- admin_set_reserve: set or remove the reserve, keep has_reserve / reserve_met in step.
-- Locks the auction row like place_bid, so a bid can't slip in between.
-- -----------------------------------------------------------------------------
create or replace function public.admin_set_reserve(p_auction_id uuid, p_reserve integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_auction public.auctions%rowtype;
  v_current integer;
begin
  if p_reserve is not null and (p_reserve <= 0 or p_reserve > 10000000) then
    raise exception 'INVALID_RESERVE' using errcode = 'P0001';
  end if;

  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then
    raise exception 'AUCTION_NOT_FOUND' using errcode = 'P0001';
  end if;

  if v_auction.status::text not in ('draft', 'upcoming', 'live') then
    raise exception 'AUCTION_CLOSED' using errcode = 'P0001';
  end if;

  -- While bidding is open the reserve may only go down or be removed.
  if v_auction.status = 'live' then
    select reserve_price into v_current from public.auction_private where auction_id = p_auction_id;
    if p_reserve is not null and (v_current is null or p_reserve > v_current) then
      raise exception 'RESERVE_RAISE_WHILE_LIVE' using errcode = 'P0001';
    end if;
  end if;

  insert into public.auction_private (auction_id, reserve_price)
  values (p_auction_id, p_reserve)
  on conflict (auction_id) do update set reserve_price = excluded.reserve_price;

  update public.auctions
     set has_reserve = p_reserve is not null,
         reserve_met = (p_reserve is null or coalesce(current_bid, 0) >= p_reserve)
   where id = p_auction_id;

  return jsonb_build_object('has_reserve', p_reserve is not null, 'reserve', p_reserve);
end $$;

revoke all on function public.admin_set_reserve(uuid, integer) from public, anon, authenticated;
grant execute on function public.admin_set_reserve(uuid, integer) to service_role;

-- -----------------------------------------------------------------------------
-- admin_set_schedule: set start and end. A live auction's start stays fixed and
-- its end may only move later.
-- -----------------------------------------------------------------------------
create or replace function public.admin_set_schedule(p_auction_id uuid, p_starts_at timestamptz, p_ends_at timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_auction public.auctions%rowtype;
begin
  if p_starts_at is null or p_ends_at is null then
    raise exception 'SCHEDULE_REQUIRED' using errcode = 'P0001';
  end if;
  if p_ends_at <= p_starts_at then
    raise exception 'END_BEFORE_START' using errcode = 'P0001';
  end if;
  if p_ends_at <= now() then
    raise exception 'END_IN_PAST' using errcode = 'P0001';
  end if;

  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then
    raise exception 'AUCTION_NOT_FOUND' using errcode = 'P0001';
  end if;

  if v_auction.status = 'live' then
    if p_ends_at <= v_auction.ends_at then
      raise exception 'END_EARLIER_WHILE_LIVE' using errcode = 'P0001';
    end if;
    update public.auctions set ends_at = p_ends_at where id = p_auction_id;
    return jsonb_build_object('starts_at', v_auction.starts_at, 'ends_at', p_ends_at);
  end if;

  if v_auction.status::text not in ('draft', 'upcoming') then
    raise exception 'AUCTION_CLOSED' using errcode = 'P0001';
  end if;

  update public.auctions set starts_at = p_starts_at, ends_at = p_ends_at where id = p_auction_id;
  return jsonb_build_object('starts_at', p_starts_at, 'ends_at', p_ends_at);
end $$;

revoke all on function public.admin_set_schedule(uuid, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.admin_set_schedule(uuid, timestamptz, timestamptz) to service_role;

-- advance_auction_states() is unchanged: it only moves 'upcoming' and 'live'
-- rows, so 'rejected' and 'withdrawn' auctions are never touched.


-- =============================================================================
-- Migration: 0006_demo_data.sql
-- =============================================================================
-- =============================================================================
-- Demo data (admin "Demo data" panel, only when ENABLE_DEMO_DATA=true)
-- Idempotent: safe to run more than once. Drops no tables, columns or data.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Flags. Demo rows are created and removed only by the app's service role.
-- Browser clients can't set them: is_demo is not in any insert or update grant.
-- -----------------------------------------------------------------------------
alter table public.auctions add column if not exists is_demo boolean not null default false;
alter table public.profiles add column if not exists is_demo boolean not null default false;

create index if not exists auctions_is_demo_idx on public.auctions (is_demo) where is_demo;
create index if not exists profiles_is_demo_idx on public.profiles (is_demo) where is_demo;

-- -----------------------------------------------------------------------------
-- comments_set_flags: browser users are still forced to be the author and to
-- post "now". Server-side inserts with the service role (auth.uid() is null) may
-- set user_id and created_at, so demo comments can have an author and an age.
-- Browser users can't choose user_id or created_at either way: neither is in
-- their insert column grant.
-- -----------------------------------------------------------------------------
create or replace function public.comments_set_flags()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then
    new.user_id := auth.uid();
    new.created_at := now();
  end if;
  if new.user_id is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'P0001';
  end if;
  new.created_at := coalesce(new.created_at, now());

  -- A seller reply is a comment by the car's seller or by an admin.
  new.is_seller_reply := exists (
    select 1 from public.auctions a where a.id = new.auction_id and a.seller_id = new.user_id
  ) or exists (
    select 1 from public.profiles p where p.id = new.user_id and p.role = 'admin'
  );

  if new.parent_id is not null and not exists (
    select 1 from public.comments c where c.id = new.parent_id and c.auction_id = new.auction_id
  ) then
    raise exception 'INVALID_PARENT' using errcode = 'P0001';
  end if;
  return new;
end $$;

-- Make the comments insert grant match what 0001 intended. Supabase grants every
-- new table full INSERT to authenticated by default and 0001 never revoked it for
-- comments, so until now only the trigger above stopped a browser user from
-- choosing user_id. Revoking table-level INSERT also clears column grants, so the
-- three allowed columns are granted again right after.
revoke insert on public.comments from anon, authenticated;
grant insert (auction_id, parent_id, content) on public.comments to authenticated;

-- -----------------------------------------------------------------------------
-- place_bid: same as 0001, plus demo listings refuse every bid (DEMO_AUCTION).
-- create or replace keeps the existing grants (execute for authenticated only).
-- -----------------------------------------------------------------------------
create or replace function public.place_bid(p_auction_id uuid, p_amount integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid       uuid := auth.uid();
  v_profile   public.profiles%rowtype;
  v_auction   public.auctions%rowtype;
  v_hold      public.bid_holds%rowtype;
  v_min_next  integer;
  v_reserve   integer;
  v_extended  boolean := false;
  v_bid_id    uuid;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'P0001';
  end if;

  if p_amount is null or p_amount <= 0 or p_amount > 10000000 then
    raise exception 'INVALID_AMOUNT' using errcode = 'P0001';
  end if;

  select * into v_profile from public.profiles where id = v_uid;
  if not found or not v_profile.is_verified_bidder then
    raise exception 'NOT_VERIFIED' using errcode = 'P0001';
  end if;

  -- Lock the auction row. Every other bid on this auction waits here.
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then
    raise exception 'AUCTION_NOT_FOUND' using errcode = 'P0001';
  end if;

  -- Demo listings (0006) never take real bids.
  if v_auction.is_demo then
    raise exception 'DEMO_AUCTION' using errcode = 'P0001';
  end if;

  if v_auction.status <> 'live' or now() < v_auction.starts_at then
    raise exception 'AUCTION_NOT_LIVE' using errcode = 'P0001';
  end if;

  if now() >= v_auction.ends_at then
    raise exception 'AUCTION_ENDED' using errcode = 'P0001';
  end if;

  if v_auction.seller_id = v_uid then
    raise exception 'OWN_AUCTION' using errcode = 'P0001';
  end if;

  if v_auction.leading_bidder_id = v_uid then
    raise exception 'ALREADY_LEADING' using errcode = 'P0001';
  end if;

  select * into v_hold from public.bid_holds
   where auction_id = p_auction_id and user_id = v_uid and status = 'authorized'
   limit 1;
  if not found then
    raise exception 'HOLD_REQUIRED' using errcode = 'P0001';
  end if;

  v_min_next := case
    when v_auction.current_bid is null then v_auction.starting_bid
    else v_auction.current_bid + v_auction.min_bid_increment
  end;

  if p_amount < v_min_next then
    raise exception 'BID_TOO_LOW' using errcode = 'P0001', detail = v_min_next::text;
  end if;

  -- Anti-sniping: a bid in the final 2 minutes extends the end by 2 minutes.
  if v_auction.ends_at - now() <= interval '2 minutes' then
    v_auction.ends_at := v_auction.ends_at + interval '2 minutes';
    v_extended := true;
  end if;

  select reserve_price into v_reserve from public.auction_private where auction_id = p_auction_id;

  insert into public.bids (auction_id, bidder_id, amount, stripe_payment_intent_id)
  values (p_auction_id, v_uid, p_amount, v_hold.stripe_payment_intent_id)
  returning id into v_bid_id;

  -- This UPDATE is what Realtime broadcasts to every connected client.
  update public.auctions
     set current_bid       = p_amount,
         leading_bidder_id = v_uid,
         bid_count         = bid_count + 1,
         ends_at           = v_auction.ends_at,
         reserve_met       = (v_reserve is null or p_amount >= v_reserve)
   where id = p_auction_id;

  return jsonb_build_object(
    'bid_id',      v_bid_id,
    'current_bid', p_amount,
    'bid_count',   v_auction.bid_count + 1,
    'ends_at',     v_auction.ends_at,
    'extended',    v_extended,
    'min_next',    p_amount + v_auction.min_bid_increment
  );
end $$;

revoke all on function public.place_bid(uuid, integer) from public, anon;
grant execute on function public.place_bid(uuid, integer) to authenticated;


-- =============================================================================
-- Migration: 0007_listing_details.sql
-- =============================================================================
-- =============================================================================
-- Structured listing details: highlights, equipment, modifications, known flaws,
-- service history, items included, ownership, seller type, registration.
-- Idempotent: safe to run more than once. Drops no tables, columns or data
-- (only this file's own check constraints are dropped and re-created).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Validators. Check constraints can't use subqueries, so the per-item rules
-- live in immutable functions the constraints call.
-- -----------------------------------------------------------------------------

-- A JSON array of at most max_items strings, each at most max_len characters.
create or replace function public.biddr_text_list_ok(j jsonb, max_items integer, max_len integer)
returns boolean language sql immutable as $$
  select j is null or (
    jsonb_typeof(j) = 'array'
    and jsonb_array_length(j) <= max_items
    and not exists (
      select 1 from jsonb_array_elements(j) e
       where jsonb_typeof(e) <> 'string' or char_length(e #>> '{}') > max_len
    )
  )
$$;

-- A JSON array of at most 40 rows like
-- { "date": "2024-05", "mileage_km": 48500, "description": "...", "workshop": "..." }.
create or replace function public.biddr_service_history_ok(j jsonb)
returns boolean language sql immutable as $$
  select j is null or (
    jsonb_typeof(j) = 'array'
    and jsonb_array_length(j) <= 40
    and not exists (
      select 1 from jsonb_array_elements(j) e
       where jsonb_typeof(e) <> 'object'
          or coalesce(e ->> 'date', '') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
          or jsonb_typeof(e -> 'mileage_km') <> 'number'
          or (e ->> 'mileage_km')::numeric not between 0 and 2000000
          or jsonb_typeof(e -> 'description') <> 'string'
          or char_length(e ->> 'description') not between 1 and 300
          or (e ? 'workshop' and jsonb_typeof(e -> 'workshop') not in ('string', 'null'))
          or char_length(coalesce(e ->> 'workshop', '')) > 300
    )
  )
$$;

-- -----------------------------------------------------------------------------
-- Columns
-- -----------------------------------------------------------------------------
alter table public.auctions
  add column if not exists body_style            text,
  add column if not exists interior_color        text,
  add column if not exists seller_type           text not null default 'private',
  add column if not exists dealer_name           text,
  add column if not exists dealer_registry_code  text,
  add column if not exists registration_country  text,
  add column if not exists is_registered         boolean,
  add column if not exists owner_count           smallint,
  add column if not exists highlights            jsonb not null default '[]'::jsonb,
  add column if not exists equipment             jsonb not null default '[]'::jsonb,
  add column if not exists modifications         jsonb not null default '[]'::jsonb,
  add column if not exists known_flaws           jsonb not null default '[]'::jsonb,
  add column if not exists items_included        jsonb not null default '[]'::jsonb,
  add column if not exists no_known_flaws        boolean not null default false,
  add column if not exists no_modifications      boolean not null default false,
  add column if not exists service_history       jsonb not null default '[]'::jsonb,
  add column if not exists seller_notes          text,
  add column if not exists editor_take           text;

-- -----------------------------------------------------------------------------
-- Constraints (named, so re-running replaces them instead of duplicating)
-- -----------------------------------------------------------------------------
alter table public.auctions drop constraint if exists auctions_body_style_check;
alter table public.auctions add constraint auctions_body_style_check
  check (body_style is null or body_style in ('coupe', 'sedan', 'estate', 'hatchback', 'convertible', 'suv', 'other'));

alter table public.auctions drop constraint if exists auctions_interior_color_check;
alter table public.auctions add constraint auctions_interior_color_check
  check (interior_color is null or char_length(interior_color) <= 60);

alter table public.auctions drop constraint if exists auctions_seller_type_check;
alter table public.auctions add constraint auctions_seller_type_check
  check (seller_type in ('private', 'dealer'));

alter table public.auctions drop constraint if exists auctions_dealer_details_check;
alter table public.auctions add constraint auctions_dealer_details_check
  check (
    (dealer_name is null or char_length(dealer_name) <= 120)
    and (dealer_registry_code is null or char_length(dealer_registry_code) <= 40)
  );

-- Added only when missing: 0018 replaces it with a check for every EU country,
-- and re-running this file must not narrow it back to the Baltics.
do $$ begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.auctions'::regclass
                    and conname = 'auctions_registration_country_check') then
    alter table public.auctions add constraint auctions_registration_country_check
      check (registration_country is null or registration_country in ('EE', 'LV', 'LT', 'other_eu', 'non_eu'));
  end if;
end $$;

alter table public.auctions drop constraint if exists auctions_owner_count_check;
alter table public.auctions add constraint auctions_owner_count_check
  check (owner_count is null or owner_count between 1 and 30);

alter table public.auctions drop constraint if exists auctions_highlights_check;
alter table public.auctions add constraint auctions_highlights_check check (public.biddr_text_list_ok(highlights, 40, 300));

alter table public.auctions drop constraint if exists auctions_equipment_check;
alter table public.auctions add constraint auctions_equipment_check check (public.biddr_text_list_ok(equipment, 40, 300));

alter table public.auctions drop constraint if exists auctions_modifications_check;
alter table public.auctions add constraint auctions_modifications_check check (public.biddr_text_list_ok(modifications, 40, 300));

alter table public.auctions drop constraint if exists auctions_known_flaws_check;
alter table public.auctions add constraint auctions_known_flaws_check check (public.biddr_text_list_ok(known_flaws, 40, 300));

alter table public.auctions drop constraint if exists auctions_items_included_check;
alter table public.auctions add constraint auctions_items_included_check check (public.biddr_text_list_ok(items_included, 40, 300));

alter table public.auctions drop constraint if exists auctions_service_history_check;
alter table public.auctions add constraint auctions_service_history_check check (public.biddr_service_history_ok(service_history));

alter table public.auctions drop constraint if exists auctions_seller_notes_check;
alter table public.auctions add constraint auctions_seller_notes_check
  check (seller_notes is null or char_length(seller_notes) <= 2000);

alter table public.auctions drop constraint if exists auctions_editor_take_check;
alter table public.auctions add constraint auctions_editor_take_check
  check (editor_take is null or char_length(editor_take) <= 1500);

-- -----------------------------------------------------------------------------
-- Grants: sellers may write everything above except editor_take ("Biddr's take"),
-- which only admins write (through the service role). Column grants are additive.
-- -----------------------------------------------------------------------------
grant insert (body_style, interior_color, seller_type, dealer_name, dealer_registry_code, registration_country,
              is_registered, owner_count, highlights, equipment, modifications, known_flaws, items_included,
              no_known_flaws, no_modifications, service_history, seller_notes)
  on public.auctions to authenticated;
grant update (body_style, interior_color, seller_type, dealer_name, dealer_registry_code, registration_country,
              is_registered, owner_count, highlights, equipment, modifications, known_flaws, items_included,
              no_known_flaws, no_modifications, service_history, seller_notes)
  on public.auctions to authenticated;


-- =============================================================================
-- Migration: 0008_bidder_requirements.sql
-- =============================================================================
-- =============================================================================
-- Bidder requirements: a complete profile and accepted bidding terms before
-- anyone can bid. Enforced with triggers, so place_bid (changed by earlier
-- migrations) is not redefined here.
-- Idempotent: safe to run more than once. Drops no tables, columns or data
-- (only this file's own triggers are dropped and re-created).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Columns. Written only by accept_bidding_terms(); browsers get no UPDATE grant.
-- -----------------------------------------------------------------------------
alter table public.profiles
  add column if not exists bidding_terms_version     text,
  add column if not exists bidding_terms_accepted_at timestamptz,
  add column if not exists age_confirmed_at          timestamptz;

-- 0001 never granted these; revoke anyway so the rule holds even if grants change.
revoke update (bidding_terms_version, bidding_terms_accepted_at, age_confirmed_at)
  on public.profiles from anon, authenticated;

-- -----------------------------------------------------------------------------
-- The current terms version. Change the string to make everyone accept again.
-- -----------------------------------------------------------------------------
create or replace function public.current_bidding_terms_version()
returns text language sql stable as $$
  select '2026-11-draft-1'::text
$$;
grant execute on function public.current_bidding_terms_version() to anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Internal checks (security definer: they read full_name and phone, which
-- browsers can't). Not callable from the browser.
-- -----------------------------------------------------------------------------
create or replace function public.bidder_profile_complete(p_user uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((
    select nullif(btrim(username), '') is not null
       and nullif(btrim(full_name), '') is not null
       and country is not null
       and nullif(btrim(phone), '') is not null
      from public.profiles where id = p_user
  ), false)
$$;

create or replace function public.bidder_terms_accepted(p_user uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((
    select bidding_terms_version = public.current_bidding_terms_version()
      from public.profiles where id = p_user
  ), false)
$$;

revoke all on function public.bidder_profile_complete(uuid) from public, anon, authenticated;
revoke all on function public.bidder_terms_accepted(uuid) from public, anon, authenticated;
grant execute on function public.bidder_profile_complete(uuid) to service_role;
grant execute on function public.bidder_terms_accepted(uuid) to service_role;

-- -----------------------------------------------------------------------------
-- bidder_status(): what the signed-in user still needs before bidding.
-- -----------------------------------------------------------------------------
create or replace function public.bidder_status()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'P0001';
  end if;
  return jsonb_build_object(
    'profile_complete', public.bidder_profile_complete(v_uid),
    'terms_accepted',   public.bidder_terms_accepted(v_uid),
    'current_version',  public.current_bidding_terms_version()
  );
end $$;

revoke all on function public.bidder_status() from public, anon;
grant execute on function public.bidder_status() to authenticated;

-- -----------------------------------------------------------------------------
-- accept_bidding_terms(): records acceptance (and the 18+ confirmation) for the
-- caller's own profile, only for the current version.
-- -----------------------------------------------------------------------------
create or replace function public.accept_bidding_terms(p_version text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'P0001';
  end if;
  if p_version is distinct from public.current_bidding_terms_version() then
    raise exception 'TERMS_VERSION_MISMATCH' using errcode = 'P0001';
  end if;

  update public.profiles
     set bidding_terms_version     = p_version,
         bidding_terms_accepted_at = now(),
         age_confirmed_at          = now()
   where id = v_uid;
  if not found then
    raise exception 'PROFILE_INCOMPLETE' using errcode = 'P0001';
  end if;

  return public.bidder_status();
end $$;

revoke all on function public.accept_bidding_terms(text) from public, anon;
grant execute on function public.accept_bidding_terms(text) to authenticated;

-- -----------------------------------------------------------------------------
-- Bids: a signed-in bidder needs a complete profile and the current terms.
-- Service-role inserts (auth.uid() is null, e.g. demo data) are not affected.
-- -----------------------------------------------------------------------------
create or replace function public.bids_require_bidder()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  if not public.bidder_profile_complete(new.bidder_id) then
    raise exception 'PROFILE_INCOMPLETE' using errcode = 'P0001';
  end if;
  if not public.bidder_terms_accepted(new.bidder_id) then
    raise exception 'TERMS_NOT_ACCEPTED' using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists bids_require_bidder on public.bids;
create trigger bids_require_bidder
  before insert on public.bids
  for each row execute function public.bids_require_bidder();

-- -----------------------------------------------------------------------------
-- Comments: a signed-in commenter needs a username and country (no terms needed).
-- -----------------------------------------------------------------------------
create or replace function public.comments_require_profile()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  if not exists (
    select 1 from public.profiles
     where id = auth.uid() and nullif(btrim(username), '') is not null and country is not null
  ) then
    raise exception 'PROFILE_INCOMPLETE' using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists comments_require_profile on public.comments;
create trigger comments_require_profile
  before insert on public.comments
  for each row execute function public.comments_require_profile();


-- =============================================================================
-- Migration: 0009_notifications.sql
-- =============================================================================
-- =============================================================================
-- In-app notifications (header bell, /account/notifications).
-- Rows store only the type and ids/data, never finished sentences, so the app
-- can word (and later translate) them. Created by triggers only.
-- Idempotent: safe to run more than once. Drops no tables, columns or data
-- (only this file's own policies, triggers and constraint are re-created).
-- place_bid and the existing comment triggers are not touched.
-- =============================================================================

create table if not exists public.notifications (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles (id) on delete cascade,
  type        text not null,
  auction_id  uuid references public.auctions (id) on delete cascade,
  comment_id  uuid references public.comments (id) on delete cascade,
  actor_id    uuid references public.profiles (id) on delete set null,
  data        jsonb not null default '{}'::jsonb,
  read_at     timestamptz,
  created_at  timestamptz not null default now()
);

-- Replaced only when the current check is missing or doesn't allow every type
-- below, so re-running this file never narrows a list a later migration widened.
do $$
declare
  v_def text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  if v_def is null or exists (
    select 1 from unnest(array['question', 'answer', 'outbid', 'listing_approved', 'listing_rejected',
  'auction_live', 'auction_ended', 'auction_won', 'listing_submitted']) as t(v)
     where position(quote_literal(t.v) in v_def) = 0
  ) then
    alter table public.notifications drop constraint if exists notifications_type_check;
    alter table public.notifications add constraint notifications_type_check check (type in (
      'question', 'answer', 'outbid', 'listing_approved', 'listing_rejected',
      'auction_live', 'auction_ended', 'auction_won', 'listing_submitted'
    ));
  end if;
end $$;

create index if not exists notifications_user_created_idx on public.notifications (user_id, created_at desc);
create index if not exists notifications_user_unread_idx on public.notifications (user_id) where read_at is null;

-- -----------------------------------------------------------------------------
-- Access: users read their own rows and may only set read_at on them.
-- No browser INSERT or DELETE: rows come from the triggers below.
-- -----------------------------------------------------------------------------
alter table public.notifications enable row level security;
revoke all on public.notifications from anon, authenticated;
grant select on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;
grant all on public.notifications to service_role;

drop policy if exists "users read own notifications" on public.notifications;
create policy "users read own notifications" on public.notifications
  for select to authenticated using (user_id = auth.uid());

drop policy if exists "users mark own notifications read" on public.notifications;
create policy "users mark own notifications read" on public.notifications
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Live updates for the bell (Realtime applies the SELECT policy above).
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notifications'
  ) then
    alter publication supabase_realtime add table public.notifications;
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- Helper: one place for "never tell people about their own action".
-- -----------------------------------------------------------------------------
create or replace function public.notify(
  p_user uuid, p_type text, p_auction uuid, p_comment uuid, p_actor uuid, p_data jsonb default '{}'::jsonb
) returns void language plpgsql security definer set search_path = public as $$
begin
  if p_user is null or p_user = p_actor then
    return;
  end if;
  insert into public.notifications (user_id, type, auction_id, comment_id, actor_id, data)
  values (p_user, p_type, p_auction, p_comment, p_actor, coalesce(p_data, '{}'::jsonb));
end $$;
revoke all on function public.notify(uuid, text, uuid, uuid, uuid, jsonb) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- Comments: a question to the seller, and the seller's answer to the asker.
-- Runs AFTER INSERT, so the existing BEFORE triggers have already set user_id.
-- -----------------------------------------------------------------------------
create or replace function public.notifications_on_comment()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_auction public.auctions%rowtype;
  v_parent_author uuid;
begin
  select * into v_auction from public.auctions where id = new.auction_id;
  if not found or v_auction.is_demo then
    return null;
  end if;

  if new.parent_id is null then
    if new.user_id <> v_auction.seller_id then
      perform public.notify(v_auction.seller_id, 'question', new.auction_id, new.id, new.user_id);
    end if;
  elsif new.user_id = v_auction.seller_id then
    select user_id into v_parent_author from public.comments where id = new.parent_id;
    perform public.notify(v_parent_author, 'answer', new.auction_id, new.id, new.user_id);
  end if;
  return null;
end $$;

drop trigger if exists notifications_on_comment on public.comments;
create trigger notifications_on_comment
  after insert on public.comments
  for each row execute function public.notifications_on_comment();

-- -----------------------------------------------------------------------------
-- Bids: tell the previous leader they were outbid. The previous leader is read
-- from the bid history (highest earlier bid), which is correct whatever order
-- place_bid inserts the bid and updates the auction in.
-- -----------------------------------------------------------------------------
create or replace function public.notifications_on_bid()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_demo boolean;
  v_previous uuid;
begin
  select is_demo into v_demo from public.auctions where id = new.auction_id;
  if v_demo is distinct from false then
    return null;
  end if;

  select bidder_id into v_previous
    from public.bids
   where auction_id = new.auction_id and id <> new.id
   order by amount desc, created_at desc
   limit 1;

  if v_previous is not null and v_previous <> new.bidder_id then
    perform public.notify(v_previous, 'outbid', new.auction_id, null, new.bidder_id,
                          jsonb_build_object('amount', new.amount));
  end if;
  return null;
end $$;

drop trigger if exists notifications_on_bid on public.bids;
create trigger notifications_on_bid
  after insert on public.bids
  for each row execute function public.notifications_on_bid();

-- -----------------------------------------------------------------------------
-- Auction status changes: seller (and the winner on a sale).
-- status is compared as text, so 'rejected' (added in 0004) is safe here.
-- -----------------------------------------------------------------------------
create or replace function public.notifications_on_auction_status()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_from text := old.status::text;
  v_to   text := new.status::text;
  v_actor uuid := auth.uid(); -- null for admin actions (service role) and the cron job
begin
  if new.is_demo or v_from = v_to then
    return null;
  end if;

  if v_from = 'draft' and v_to = 'upcoming' then
    perform public.notify(new.seller_id, 'listing_approved', new.id, null, v_actor,
                          jsonb_build_object('starts_at', new.starts_at));
  elsif v_to = 'rejected' then
    perform public.notify(new.seller_id, 'listing_rejected', new.id, null, v_actor);
  elsif v_from = 'upcoming' and v_to = 'live' then
    perform public.notify(new.seller_id, 'auction_live', new.id, null, v_actor);
  elsif v_from = 'live' and v_to in ('sold', 'reserve_not_met', 'ended') then
    perform public.notify(new.seller_id, 'auction_ended', new.id, null, v_actor,
                          jsonb_build_object('status', v_to, 'final_bid', new.current_bid));
    if v_to = 'sold' then
      perform public.notify(new.leading_bidder_id, 'auction_won', new.id, null, v_actor,
                            jsonb_build_object('final_bid', new.current_bid));
    end if;
  end if;
  return null;
end $$;

drop trigger if exists notifications_on_auction_status on public.auctions;
create trigger notifications_on_auction_status
  after update of status on public.auctions
  for each row execute function public.notifications_on_auction_status();

-- -----------------------------------------------------------------------------
-- New listing submitted: every admin (except the seller, if an admin sells).
-- -----------------------------------------------------------------------------
create or replace function public.notifications_on_auction_insert()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_admin uuid;
begin
  if new.is_demo or new.status::text <> 'draft' then
    return null;
  end if;
  for v_admin in select id from public.profiles where role = 'admin' loop
    perform public.notify(v_admin, 'listing_submitted', new.id, null, new.seller_id);
  end loop;
  return null;
end $$;

drop trigger if exists notifications_on_auction_insert on public.auctions;
create trigger notifications_on_auction_insert
  after insert on public.auctions
  for each row execute function public.notifications_on_auction_insert();

-- -----------------------------------------------------------------------------
-- Housekeeping: delete notifications older than 90 days, daily at 03:17 UTC.
-- cron.schedule with a job name replaces an existing job of that name.
-- -----------------------------------------------------------------------------
select cron.schedule(
  'purge-old-notifications',
  '17 3 * * *',
  $$delete from public.notifications where created_at < now() - interval '90 days'$$
);


-- =============================================================================
-- Migration: 0010_watchlist.sql
-- =============================================================================
-- =============================================================================
-- Watchlist: members follow auctions; bidders follow automatically. Watchers get
-- "starts now" and "ends within the hour" notifications (reusing 0009).
-- Idempotent: safe to run more than once. Drops no tables, columns or data
-- (only this file's own policies, triggers and the notifications type check are
-- re-created). place_bid and existing triggers are not touched.
-- =============================================================================

create table if not exists public.watchlist (
  user_id    uuid not null references public.profiles (id) on delete cascade,
  auction_id uuid not null references public.auctions (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, auction_id)
);
create index if not exists watchlist_auction_idx on public.watchlist (auction_id);

-- -----------------------------------------------------------------------------
-- Access: own rows only. You can only watch auctions you can see (not someone
-- else's draft or rejected listing); the subquery runs under the auctions RLS.
-- -----------------------------------------------------------------------------
alter table public.watchlist enable row level security;
revoke all on public.watchlist from anon, authenticated;
grant select, insert, delete on public.watchlist to authenticated;
grant all on public.watchlist to service_role;

drop policy if exists "users read own watchlist" on public.watchlist;
create policy "users read own watchlist" on public.watchlist
  for select to authenticated using (user_id = auth.uid());

drop policy if exists "users add to own watchlist" on public.watchlist;
create policy "users add to own watchlist" on public.watchlist
  for insert to authenticated
  with check (
    user_id = auth.uid()
    and exists (select 1 from public.auctions a where a.id = auction_id and a.status::text not in ('draft', 'rejected'))
  );

drop policy if exists "users remove from own watchlist" on public.watchlist;
create policy "users remove from own watchlist" on public.watchlist
  for delete to authenticated using (user_id = auth.uid());

-- -----------------------------------------------------------------------------
-- auctions.watch_count, kept in step by triggers (never below 0). Browsers can
-- read it (auctions has a table-wide SELECT grant) but not write it.
-- -----------------------------------------------------------------------------
alter table public.auctions add column if not exists watch_count integer not null default 0;

create or replace function public.watchlist_count()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    update public.auctions set watch_count = watch_count + 1 where id = new.auction_id;
    return new;
  end if;
  -- On a cascade from a deleted auction the row is already gone: this updates nothing.
  update public.auctions set watch_count = greatest(0, watch_count - 1) where id = old.auction_id;
  return old;
end $$;

drop trigger if exists watchlist_count on public.watchlist;
create trigger watchlist_count
  after insert or delete on public.watchlist
  for each row execute function public.watchlist_count();

-- Backfill from the real watchlist. Demo rows keep their made-up counts.
update public.auctions a
   set watch_count = coalesce((select count(*) from public.watchlist w where w.auction_id = a.id), 0)
 where not a.is_demo
   and a.watch_count is distinct from coalesce((select count(*) from public.watchlist w where w.auction_id = a.id), 0);

-- -----------------------------------------------------------------------------
-- Auto-watch: bidding on a car adds it to the bidder's watchlist.
-- Only for signed-in bids (auth.uid() set); server-side inserts are skipped.
-- -----------------------------------------------------------------------------
create or replace function public.watchlist_on_bid()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    return null;
  end if;
  insert into public.watchlist (user_id, auction_id) values (new.bidder_id, new.auction_id)
  on conflict do nothing;
  return null;
end $$;

drop trigger if exists watchlist_on_bid on public.bids;
create trigger watchlist_on_bid
  after insert on public.bids
  for each row execute function public.watchlist_on_bid();

-- -----------------------------------------------------------------------------
-- Notifications: two new types, each at most once per user and auction.
-- -----------------------------------------------------------------------------
-- Replaced only when the current check is missing or doesn't allow every type
-- below, so re-running this file never narrows a list a later migration widened.
do $$
declare
  v_def text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  if v_def is null or exists (
    select 1 from unnest(array['question', 'answer', 'outbid', 'listing_approved', 'listing_rejected',
  'auction_live', 'auction_ended', 'auction_won', 'listing_submitted',
  'watch_ending_soon', 'watch_live']) as t(v)
     where position(quote_literal(t.v) in v_def) = 0
  ) then
    alter table public.notifications drop constraint if exists notifications_type_check;
    alter table public.notifications add constraint notifications_type_check check (type in (
      'question', 'answer', 'outbid', 'listing_approved', 'listing_rejected',
      'auction_live', 'auction_ended', 'auction_won', 'listing_submitted',
      'watch_ending_soon', 'watch_live'
    ));
  end if;
end $$;

create unique index if not exists notifications_watch_once_idx
  on public.notifications (user_id, auction_id, type)
  where type in ('watch_ending_soon', 'watch_live');

-- Upcoming -> live: tell the watchers (the seller gets auction_live from 0009 instead).
create or replace function public.notifications_on_watched_live()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.is_demo or old.status::text <> 'upcoming' or new.status::text <> 'live' then
    return null;
  end if;
  insert into public.notifications (user_id, type, auction_id)
  select w.user_id, 'watch_live', new.id
    from public.watchlist w
   where w.auction_id = new.id and w.user_id <> new.seller_id
  on conflict (user_id, auction_id, type) where type in ('watch_ending_soon', 'watch_live') do nothing;
  return null;
end $$;

drop trigger if exists notifications_on_watched_live on public.auctions;
create trigger notifications_on_watched_live
  after update of status on public.auctions
  for each row execute function public.notifications_on_watched_live();

-- Live auctions ending within 60 minutes: tell the watchers once (a late-bid
-- extension doesn't send a second one).
create or replace function public.notify_watch_ending_soon()
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_count integer;
begin
  insert into public.notifications (user_id, type, auction_id, data)
  select w.user_id, 'watch_ending_soon', a.id, jsonb_build_object('ends_at', a.ends_at)
    from public.auctions a
    join public.watchlist w on w.auction_id = a.id
   where a.status = 'live'
     and not a.is_demo
     and a.ends_at > now()
     and a.ends_at <= now() + interval '60 minutes'
     and w.user_id <> a.seller_id
  on conflict (user_id, auction_id, type) where type in ('watch_ending_soon', 'watch_live') do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

revoke all on function public.notify_watch_ending_soon() from public, anon, authenticated;
grant execute on function public.notify_watch_ending_soon() to service_role;

-- Every 5 minutes. Scheduling by name replaces the job on re-runs.
select cron.schedule('watch-ending-soon', '*/5 * * * *', $$select public.notify_watch_ending_soon()$$);


-- =============================================================================
-- Migration: 0011_newly_listed_index.sql
-- =============================================================================
-- =============================================================================
-- Home page "Newly listed" tab: live auctions by starts_at, newest first.
-- The existing (status, ends_at) index doesn't cover ordering by start time; this
-- one serves "Newly listed" (status = 'live', starts_at desc) and "Coming up"
-- (status = 'upcoming', starts_at asc, read backwards).
-- Idempotent: safe to run more than once. No data changes.
-- =============================================================================
create index if not exists auctions_status_starts_idx on public.auctions (status, starts_at desc);


-- =============================================================================
-- Migration: 0012_search.sql
-- =============================================================================
-- =============================================================================
-- Free-text search on the home page (replaces the Make filter).
-- Idempotent: safe to run more than once. Drops no tables, columns or data.
-- place_bid is not touched.
-- =============================================================================

-- Supabase keeps extensions in the "extensions" schema; this file looks there too.
create schema if not exists extensions;
create extension if not exists pg_trgm with schema extensions;
create extension if not exists unaccent with schema extensions;
set search_path = public, extensions;
-- Supabase already allows this; repeated so the search functions work for everyone.
grant usage on schema extensions to anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Normalising text. Both columns and queries use these, so they always agree.
-- -----------------------------------------------------------------------------

-- Lowercase, no accents, any punctuation (hyphens, dots, slashes...) turned
-- into a single space between words: "Mercedes-AMG C 63 S" -> "mercedes amg c 63 s".
create or replace function public.search_spaced(t text)
returns text language sql stable set search_path = public, extensions as $$
  select trim(regexp_replace(lower(unaccent(coalesce(t, ''))), '[^a-z0-9]+', ' ', 'g'))
$$;

-- Everything removed, used to spot exact model matches: "RS 6" -> "rs6".
create or replace function public.search_compact(t text)
returns text language sql stable set search_path = public, extensions as $$
  select replace(public.search_spaced(t), ' ', '')
$$;

-- A 4-digit word between 1950 and next year is a model year.
create or replace function public.search_is_year(w text)
returns boolean language sql stable as $$
  select w ~ '^[0-9]{4}$' and w::int between 1950 and extract(year from now())::int + 1
$$;

-- Joins words where a letter meets a digit: {rs,6,avant} -> {"rs 6",avant},
-- {c,63,s} -> {"c 63 s"}. Model years are never joined ("bmw 2019" stays two
-- words). Joined words keep a space between their parts here; callers remove
-- it. Used for both the stored text and the query, so they always agree.
create or replace function public.search_join_words(p_words text[])
returns text[] language plpgsql stable as $$
declare
  v_out  text[] := '{}';
  v_t    text;
  v_last text;
  n      int;
begin
  foreach v_t in array coalesce(p_words, '{}') loop
    continue when v_t is null or v_t = '';
    n := coalesce(array_length(v_out, 1), 0);
    v_last := case when n > 0 then v_out[n] end;
    if v_last is not null
       and not public.search_is_year(v_t)
       and not public.search_is_year(regexp_replace(v_last, '^.* ', ''))
       and ((right(v_last, 1) ~ '[a-z]' and left(v_t, 1) ~ '[0-9]')
         or (right(v_last, 1) ~ '[0-9]' and left(v_t, 1) ~ '[a-z]')) then
      v_out[n] := v_last || ' ' || v_t;
    else
      v_out := v_out || v_t;
    end if;
  end loop;
  return v_out;
end $$;

-- search_spaced, then the space between a letter and a digit removed, so
-- "RS 6", "RS-6" and "RS.6" all become "rs6" and "C 63 S" becomes "c63s".
-- Other word boundaries stay: "audi rs6 avant 2020".
create or replace function public.search_normalize(t text)
returns text language sql stable set search_path = public, extensions as $$
  select coalesce(string_agg(replace(w, ' ', ''), ' ' order by i), '')
    from unnest(public.search_join_words(
           regexp_split_to_array(public.search_spaced(t), ' '))) with ordinality as x(w, i)
$$;

-- -----------------------------------------------------------------------------
-- Aliases: vw -> volkswagen, beemer -> bmw ... Everyone may read; only the
-- service role may change them.
-- -----------------------------------------------------------------------------
create table if not exists public.search_aliases (
  alias     text primary key,
  canonical text not null
);
alter table public.search_aliases enable row level security;
revoke all on public.search_aliases from anon, authenticated;
grant select on public.search_aliases to anon, authenticated;
grant all on public.search_aliases to service_role;

drop policy if exists "search aliases are public" on public.search_aliases;
create policy "search aliases are public" on public.search_aliases for select using (true);

insert into public.search_aliases (alias, canonical) values
  ('vw', 'volkswagen'),
  ('merc', 'mercedes'),
  ('mercedes', 'mercedes'),
  ('amg', 'mercedes amg'),
  ('beemer', 'bmw'),
  ('bimmer', 'bmw'),
  ('chevy', 'chevrolet'),
  ('landy', 'land rover'),
  ('rr', 'range rover'),
  ('alfa', 'alfa romeo')
on conflict (alias) do nothing;

-- -----------------------------------------------------------------------------
-- Query -> words: split, expand aliases, then join a letter part and a number
-- part typed apart ("c 63 s" -> "c63s", "m 3" -> "m3"), exactly like
-- search_normalize; model years stay separate, so "bmw 2019" is two words.
-- A joined word keeps its parts separated by a space ("c63 amg") so a search
-- can also accept the parts on their own (see search_word_condition).
-- At most 8 words.
-- -----------------------------------------------------------------------------
create or replace function public.search_query_words(p_query text)
returns text[] language plpgsql stable set search_path = public, extensions as $$
declare
  v_expanded text[] := '{}';
  v_t        text;
  v_canon    text;
begin
  if p_query is null or btrim(p_query) = '' then
    return '{}';
  end if;

  foreach v_t in array regexp_split_to_array(public.search_spaced(left(p_query, 200)), ' ') loop
    continue when v_t = '';
    select a.canonical into v_canon from public.search_aliases a where a.alias = v_t;
    if found then
      v_expanded := v_expanded || regexp_split_to_array(public.search_spaced(v_canon), ' ');
    else
      v_expanded := v_expanded || v_t;
    end if;
  end loop;

  -- Join letters and digits, drop repeated words, keep at most 8.
  return coalesce((
    select (array_agg(w order by first_i))[1:8]
      from (select w, min(i) as first_i
              from unnest(public.search_join_words(v_expanded)) with ordinality as x(w, i)
             group by w) d), '{}');
end $$;

-- SQL condition for one query word (only [a-z0-9 ] reaches here). A model
-- year matches the year exactly; any other word must appear in search_text.
-- A joined word ("c63 amg") also matches when each part of 2+ characters
-- appears on its own, so "c63 amg" finds "C63 S AMG" too.
create or replace function public.search_word_condition(p_word text, p_col text)
returns text language plpgsql stable set search_path = public, extensions as $$
declare
  v_parts text[] := regexp_split_to_array(p_word, ' ');
  v_cond  text;
  v_alt   text := '';
  v_p     text;
begin
  if p_word !~ '^[a-z0-9 ]+$' or p_col !~ '^[a-z_.]+$' then
    raise exception 'bad search word';
  end if;
  if public.search_is_year(p_word) then
    return format('%s.year = %s', split_part(p_col, '.', 1), p_word::int);
  end if;
  v_cond := format('%s like %L', p_col, '%' || replace(p_word, ' ', '') || '%');
  if cardinality(v_parts) > 1 and not exists (select 1 from unnest(v_parts) x where length(x) < 2) then
    foreach v_p in array v_parts loop
      v_alt := v_alt || format(' and %s like %L', p_col, '%' || v_p || '%');
    end loop;
    v_cond := format('(%s or (%s))', v_cond, substr(v_alt, 6));
  end if;
  return v_cond;
end $$;

-- -----------------------------------------------------------------------------
-- auctions.search_text (search_normalize: "audi rs6 avant ...") and
-- auctions.search_words (every word boundary kept: "audi rs 6 avant ..."),
-- built from make, model, variant, title and year by a trigger (unaccent isn't
-- immutable, so a generated column isn't possible).
-- -----------------------------------------------------------------------------
alter table public.auctions
  add column if not exists search_text  text,
  add column if not exists search_words text;

create or replace function public.auctions_search_fields()
returns trigger language plpgsql set search_path = public, extensions as $$
declare
  v_source text := concat_ws(' ', new.make, new.model, new.variant, new.title, new.year::text);
begin
  new.search_words := public.search_spaced(v_source);
  new.search_text  := public.search_normalize(v_source);
  return new;
end $$;

drop trigger if exists auctions_search_fields on public.auctions;
create trigger auctions_search_fields
  before insert or update of make, model, variant, title, year on public.auctions
  for each row execute function public.auctions_search_fields();

-- Backfill (also fixes rows from before this migration; safe to repeat).
update public.auctions
   set search_words = public.search_spaced(concat_ws(' ', make, model, variant, title, year::text)),
       search_text  = public.search_normalize(concat_ws(' ', make, model, variant, title, year::text))
 where search_text is distinct from public.search_normalize(concat_ws(' ', make, model, variant, title, year::text))
    or search_words is null;

create index if not exists auctions_search_text_trgm on public.auctions using gin (search_text gin_trgm_ops);

-- -----------------------------------------------------------------------------
-- search_auctions: the home page search. Security invoker, so RLS still applies.
-- Every word must match (AND): a model year matches the year exactly, any other
-- word must appear in search_text. Ordered like the tab, exact model matches
-- first. Words are reduced to [a-z0-9] before they reach the SQL text below.
-- Returns the card columns, the row's position and the total number of matches.
-- -----------------------------------------------------------------------------
-- A later migration (0014) changes this function's result columns, which
-- "create or replace" can't undo, so drop it first when running this again.
drop function if exists public.search_auctions(text, text, text, text, int, int);

create or replace function public.search_auctions(
  p_query     text,
  p_tab       text default 'live',
  p_country   text default null,
  p_condition text default null,
  p_limit     int  default 48,
  p_offset    int  default 0
) returns table (
  id uuid, title text, make text, model text, year smallint, mileage_km integer, location_city text,
  location_country public.baltic_country, condition_type public.condition_type, inspection_partner_name text,
  gallery_urls jsonb, starting_bid integer, has_reserve boolean, reserve_met boolean, current_bid integer,
  bid_count integer, ends_at timestamptz, starts_at timestamptz, status public.auction_status, is_demo boolean,
  watch_count integer, sort_rank bigint, total_count bigint
) language plpgsql stable set search_path = public, extensions as $$
#variable_conflict use_column
declare
  v_words text[] := public.search_query_words(p_query);
  v_where text := '';
  v_order text;
  v_rank  text;
  v_w     text;
begin
  if cardinality(v_words) = 0 then
    return;
  end if;

  foreach v_w in array v_words loop
    v_where := v_where || ' and ' || public.search_word_condition(v_w, 'a.search_text');
  end loop;

  case coalesce(p_tab, 'live')
    when 'newest' then
      v_where := v_where || ' and a.status = ''live''';
      v_order := 'a.starts_at desc nulls last';
    when 'ending' then
      v_where := v_where || ' and a.status = ''live'' and a.ends_at <= now() + interval ''24 hours''';
      v_order := 'a.ends_at asc nulls last';
    when 'upcoming' then
      v_where := v_where || ' and a.status = ''upcoming''';
      v_order := 'a.starts_at asc nulls last';
    when 'past' then
      v_where := v_where || ' and a.status::text in (''ended'', ''sold'', ''reserve_not_met'')';
      v_order := 'a.ends_at desc nulls last';
    else
      v_where := v_where || ' and a.status = ''live''';
      v_order := 'a.ends_at asc nulls last';
  end case;

  if p_country ~ '^[A-Z]{2}$' then
    v_where := v_where || format(' and a.location_country::text = %L', p_country);
  end if;
  if p_condition = 'clean' then
    v_where := v_where || ' and a.condition_type = ''clean''';
  elsif p_condition = 'restored' then
    v_where := v_where || ' and a.condition_type = ''restored_accident'' and a.inspection_partner_name is not null';
  end if;

  -- Exact model (or model + variant) matches first: "m3" puts BMW M3s before
  -- an M340i. A joined word counts with its parts too ("porsche 911" -> 911).
  v_rank := format(
    'case when public.search_compact(a.model) = any(%1$L::text[])
               or public.search_compact(concat_ws('' '', a.model, a.variant)) = any(%1$L::text[]) then 0 else 1 end',
    (select array_agg(distinct x)
       from unnest(v_words) w,
            unnest(array[replace(w, ' ', '')] || regexp_split_to_array(w, ' ')) x));

  return query execute format(
    'select a.id, a.title, a.make, a.model, a.year, a.mileage_km, a.location_city, a.location_country,
            a.condition_type, a.inspection_partner_name, a.gallery_urls, a.starting_bid, a.has_reserve,
            a.reserve_met, a.current_bid, a.bid_count, a.ends_at, a.starts_at, a.status, a.is_demo,
            a.watch_count,
            row_number() over (order by %1$s, %2$s, a.id) as sort_rank,
            count(*) over () as total_count
       from public.auctions a
      where true %3$s
      order by %1$s, %2$s, a.id
      limit %4$s offset %5$s',
    v_rank, v_order, v_where,
    least(greatest(coalesce(p_limit, 48), 1), 100),
    greatest(coalesce(p_offset, 0), 0));
end $$;

grant execute on function public.search_auctions(text, text, text, text, int, int) to anon, authenticated;

-- -----------------------------------------------------------------------------
-- search_suggestions: makes and make/model/variant combinations in listings
-- people can see (not drafts or rejected), with counts. Every non-year word
-- must match. Security invoker.
-- -----------------------------------------------------------------------------
create or replace function public.search_suggestions(p_query text, p_limit int default 6)
returns table (label text, make text, model text, variant text, listing_count bigint)
language plpgsql stable set search_path = public, extensions as $$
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
        where a.status::text not in (''draft'', ''rejected'')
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


-- =============================================================================
-- Migration: 0013_optional_inspections.sql
-- =============================================================================
-- =============================================================================
-- Optional inspections: the seller decides whether to book an independent
-- inspection, for every car, clean or restored.
-- Idempotent: safe to run more than once. The only thing dropped is the check
-- constraint restored_needs_inspection; no tables, columns or data are dropped.
-- place_bid is not touched.
-- =============================================================================

-- Restored cars may now be approved without an inspection.
alter table public.auctions drop constraint if exists restored_needs_inspection;

-- The seller's choice: true = book an inspection, false = list without one,
-- null = not answered yet (listings submitted before this migration).
alter table public.auction_private add column if not exists inspection_requested boolean;

-- Inspection city is only needed when an inspection was requested.
-- (inspection_city and inspection_preferred_dates are kept as they are.)
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.auction_private'::regclass and conname = 'inspection_city_when_requested'
  ) then
    alter table public.auction_private add constraint inspection_city_when_requested
      check (inspection_requested is not true or inspection_city is not null);
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- Home page search: the History filter gains "Restored" (any restored car)
-- next to the existing restored filter. Same function as 0012 plus that one
-- branch; needs 0012 to have been run.
-- -----------------------------------------------------------------------------
set search_path = public, extensions;

-- A later migration (0014) changes this function's result columns, which
-- "create or replace" can't undo, so drop it first when running this again.
drop function if exists public.search_auctions(text, text, text, text, int, int);

create or replace function public.search_auctions(
  p_query     text,
  p_tab       text default 'live',
  p_country   text default null,
  p_condition text default null,
  p_limit     int  default 48,
  p_offset    int  default 0
) returns table (
  id uuid, title text, make text, model text, year smallint, mileage_km integer, location_city text,
  location_country public.baltic_country, condition_type public.condition_type, inspection_partner_name text,
  gallery_urls jsonb, starting_bid integer, has_reserve boolean, reserve_met boolean, current_bid integer,
  bid_count integer, ends_at timestamptz, starts_at timestamptz, status public.auction_status, is_demo boolean,
  watch_count integer, sort_rank bigint, total_count bigint
) language plpgsql stable set search_path = public, extensions as $$
#variable_conflict use_column
declare
  v_words text[] := public.search_query_words(p_query);
  v_where text := '';
  v_order text;
  v_rank  text;
  v_w     text;
begin
  if cardinality(v_words) = 0 then
    return;
  end if;

  foreach v_w in array v_words loop
    v_where := v_where || ' and ' || public.search_word_condition(v_w, 'a.search_text');
  end loop;

  case coalesce(p_tab, 'live')
    when 'newest' then
      v_where := v_where || ' and a.status = ''live''';
      v_order := 'a.starts_at desc nulls last';
    when 'ending' then
      v_where := v_where || ' and a.status = ''live'' and a.ends_at <= now() + interval ''24 hours''';
      v_order := 'a.ends_at asc nulls last';
    when 'upcoming' then
      v_where := v_where || ' and a.status = ''upcoming''';
      v_order := 'a.starts_at asc nulls last';
    when 'past' then
      v_where := v_where || ' and a.status::text in (''ended'', ''sold'', ''reserve_not_met'')';
      v_order := 'a.ends_at desc nulls last';
    else
      v_where := v_where || ' and a.status = ''live''';
      v_order := 'a.ends_at asc nulls last';
  end case;

  if p_country ~ '^[A-Z]{2}$' then
    v_where := v_where || format(' and a.location_country::text = %L', p_country);
  end if;
  if p_condition = 'clean' then
    v_where := v_where || ' and a.condition_type = ''clean''';
  elsif p_condition = 'restored' then
    v_where := v_where || ' and a.condition_type = ''restored_accident'' and a.inspection_partner_name is not null';
  elsif p_condition = 'restored_any' then
    v_where := v_where || ' and a.condition_type = ''restored_accident''';
  end if;

  -- Exact model (or model + variant) matches first: "m3" puts BMW M3s before
  -- an M340i. A joined word counts with its parts too ("porsche 911" -> 911).
  v_rank := format(
    'case when public.search_compact(a.model) = any(%1$L::text[])
               or public.search_compact(concat_ws('' '', a.model, a.variant)) = any(%1$L::text[]) then 0 else 1 end',
    (select array_agg(distinct x)
       from unnest(v_words) w,
            unnest(array[replace(w, ' ', '')] || regexp_split_to_array(w, ' ')) x));

  return query execute format(
    'select a.id, a.title, a.make, a.model, a.year, a.mileage_km, a.location_city, a.location_country,
            a.condition_type, a.inspection_partner_name, a.gallery_urls, a.starting_bid, a.has_reserve,
            a.reserve_met, a.current_bid, a.bid_count, a.ends_at, a.starts_at, a.status, a.is_demo,
            a.watch_count,
            row_number() over (order by %1$s, %2$s, a.id) as sort_rank,
            count(*) over () as total_count
       from public.auctions a
      where true %3$s
      order by %1$s, %2$s, a.id
      limit %4$s offset %5$s',
    v_rank, v_order, v_where,
    least(greatest(coalesce(p_limit, 48), 1), 100),
    greatest(coalesce(p_offset, 0), 0));
end $$;

grant execute on function public.search_auctions(text, text, text, text, int, int) to anon, authenticated;


-- =============================================================================
-- Migration: 0014_dealer_inspections.sql
-- =============================================================================
-- =============================================================================
-- Authorised dealer inspections. The only inspection Biddr accepts is a pre-sale
-- inspection by an authorised dealer of the car's brand, in any EU country. The
-- seller arranges it and uploads the report; an admin checks it during review.
-- Inspections stay optional.
--
-- Idempotent: safe to run more than once. No tables, columns or data are dropped;
-- the old partner-booking columns (inspection_requested, inspection_city,
-- inspection_preferred_dates) are kept but no longer used. place_bid is not
-- touched. search_auctions is re-created because it now also returns
-- inspection_type (a function's result columns can't be changed in place).
-- =============================================================================

-- Inspections are optional for every car (also done in 0013; repeated in case).
alter table public.auctions drop constraint if exists restored_needs_inspection;

-- -----------------------------------------------------------------------------
-- auction_private: what the seller submitted and the admin's review
-- (admin-only table; sellers write it through the server).
-- -----------------------------------------------------------------------------
alter table public.auction_private
  add column if not exists dealer_inspection_provided   boolean,
  add column if not exists dealer_name                  text,
  add column if not exists dealer_city                  text,
  add column if not exists dealer_country               text,
  add column if not exists dealer_inspection_date       date,
  add column if not exists dealer_inspection_mileage_km integer,
  add column if not exists dealer_report_paths          jsonb not null default '[]'::jsonb,
  add column if not exists inspection_review_status     text,
  add column if not exists inspection_review_note       text,
  add column if not exists inspection_reviewed_by       uuid references auth.users (id) on delete set null,
  add column if not exists inspection_reviewed_at       timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.auction_private'::regclass
                  and conname = 'inspection_review_status_check') then
    alter table public.auction_private add constraint inspection_review_status_check
      check (inspection_review_status is null or inspection_review_status in ('pending', 'accepted', 'rejected'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.auction_private'::regclass
                  and conname = 'dealer_country_eu_check') then
    alter table public.auction_private add constraint dealer_country_eu_check
      check (dealer_country is null or dealer_country in (
        'AT','BE','BG','HR','CY','CZ','DK','EE','FI','FR','DE','GR','HU','IE',
        'IT','LV','LT','LU','MT','NL','PL','PT','RO','SK','SI','ES','SE'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.auction_private'::regclass
                  and conname = 'dealer_inspection_mileage_check') then
    alter table public.auction_private add constraint dealer_inspection_mileage_check
      check (dealer_inspection_mileage_km is null or dealer_inspection_mileage_km between 0 and 2000000);
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.auction_private'::regclass
                  and conname = 'dealer_report_paths_array_check') then
    alter table public.auction_private add constraint dealer_report_paths_array_check
      check (jsonb_typeof(dealer_report_paths) = 'array' and jsonb_array_length(dealer_report_paths) <= 10);
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- auctions.inspection_type: 'authorised_dealer' once an admin accepted the
-- report; null otherwise. The public card reuses inspection_partner_name
-- (dealer name and city), inspection_date, inspection_highlights and
-- inspection_report_url (a redacted public copy only).
-- -----------------------------------------------------------------------------
alter table public.auctions add column if not exists inspection_type text;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.auctions'::regclass
                  and conname = 'auctions_inspection_type_check') then
    alter table public.auctions add constraint auctions_inspection_type_check
      check (inspection_type is null or inspection_type in ('authorised_dealer'));
  end if;
end $$;

-- Only admins set it (through the server): sellers' column grants don't include it.

-- -----------------------------------------------------------------------------
-- Storage: private bucket for the seller's original reports.
-- PDF, JPEG, PNG or WebP, at most 20 MB each. Not public: admins open files
-- through short-lived signed URLs made on the server.
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('inspection-uploads', 'inspection-uploads', false, 20971520,
        array['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Signed-in members write and delete only inside their own folder: <user id>/<draft id>/<file>.
drop policy if exists "inspection uploads: owners upload" on storage.objects;
create policy "inspection uploads: owners upload" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'inspection-uploads' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "inspection uploads: owners delete" on storage.objects;
create policy "inspection uploads: owners delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'inspection-uploads' and (storage.foldername(name))[1] = auth.uid()::text);

-- The Storage API's remove() looks the object up before deleting it, so owners can
-- see the files in their own folder (and nothing else). There is no public read.
drop policy if exists "inspection uploads: owners read own folder" on storage.objects;
create policy "inspection uploads: owners read own folder" on storage.objects
  for select to authenticated
  using (bucket_id = 'inspection-uploads' and (storage.foldername(name))[1] = auth.uid()::text);

-- -----------------------------------------------------------------------------
-- Notifications: tell the seller when their report wasn't accepted.
-- -----------------------------------------------------------------------------
-- Replaced only when the current check is missing or doesn't allow every type
-- below, so re-running this file never narrows a list a later migration widened.
do $$
declare
  v_def text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  if v_def is null or exists (
    select 1 from unnest(array['question', 'answer', 'outbid', 'listing_approved', 'listing_rejected',
  'auction_live', 'auction_ended', 'auction_won', 'listing_submitted',
  'watch_ending_soon', 'watch_live', 'inspection_rejected']) as t(v)
     where position(quote_literal(t.v) in v_def) = 0
  ) then
    alter table public.notifications drop constraint if exists notifications_type_check;
    alter table public.notifications add constraint notifications_type_check check (type in (
      'question', 'answer', 'outbid', 'listing_approved', 'listing_rejected',
      'auction_live', 'auction_ended', 'auction_won', 'listing_submitted',
      'watch_ending_soon', 'watch_live', 'inspection_rejected'
    ));
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- Home page search: "Restored, dealer inspected" now means inspection_type =
-- 'authorised_dealer', and results carry inspection_type for the badge.
-- Same function as 0013 otherwise.
-- -----------------------------------------------------------------------------
set search_path = public, extensions;

drop function if exists public.search_auctions(text, text, text, text, int, int);

create or replace function public.search_auctions(
  p_query     text,
  p_tab       text default 'live',
  p_country   text default null,
  p_condition text default null,
  p_limit     int  default 48,
  p_offset    int  default 0
) returns table (
  id uuid, title text, make text, model text, year smallint, mileage_km integer, location_city text,
  location_country public.baltic_country, condition_type public.condition_type, inspection_partner_name text,
  gallery_urls jsonb, starting_bid integer, has_reserve boolean, reserve_met boolean, current_bid integer,
  bid_count integer, ends_at timestamptz, starts_at timestamptz, status public.auction_status, is_demo boolean,
  watch_count integer, inspection_type text, sort_rank bigint, total_count bigint
) language plpgsql stable set search_path = public, extensions as $$
#variable_conflict use_column
declare
  v_words text[] := public.search_query_words(p_query);
  v_where text := '';
  v_order text;
  v_rank  text;
  v_w     text;
begin
  if cardinality(v_words) = 0 then
    return;
  end if;

  foreach v_w in array v_words loop
    v_where := v_where || ' and ' || public.search_word_condition(v_w, 'a.search_text');
  end loop;

  case coalesce(p_tab, 'live')
    when 'newest' then
      v_where := v_where || ' and a.status = ''live''';
      v_order := 'a.starts_at desc nulls last';
    when 'ending' then
      v_where := v_where || ' and a.status = ''live'' and a.ends_at <= now() + interval ''24 hours''';
      v_order := 'a.ends_at asc nulls last';
    when 'upcoming' then
      v_where := v_where || ' and a.status = ''upcoming''';
      v_order := 'a.starts_at asc nulls last';
    when 'past' then
      v_where := v_where || ' and a.status::text in (''ended'', ''sold'', ''reserve_not_met'')';
      v_order := 'a.ends_at desc nulls last';
    else
      v_where := v_where || ' and a.status = ''live''';
      v_order := 'a.ends_at asc nulls last';
  end case;

  if p_country ~ '^[A-Z]{2}$' then
    v_where := v_where || format(' and a.location_country::text = %L', p_country);
  end if;
  if p_condition = 'clean' then
    v_where := v_where || ' and a.condition_type = ''clean''';
  elsif p_condition = 'restored' then
    v_where := v_where || ' and a.condition_type = ''restored_accident'' and a.inspection_type = ''authorised_dealer''';
  elsif p_condition = 'restored_any' then
    v_where := v_where || ' and a.condition_type = ''restored_accident''';
  end if;

  -- Exact model (or model + variant) matches first: "m3" puts BMW M3s before
  -- an M340i. A joined word counts with its parts too ("porsche 911" -> 911).
  v_rank := format(
    'case when public.search_compact(a.model) = any(%1$L::text[])
               or public.search_compact(concat_ws('' '', a.model, a.variant)) = any(%1$L::text[]) then 0 else 1 end',
    (select array_agg(distinct x)
       from unnest(v_words) w,
            unnest(array[replace(w, ' ', '')] || regexp_split_to_array(w, ' ')) x));

  return query execute format(
    'select a.id, a.title, a.make, a.model, a.year, a.mileage_km, a.location_city, a.location_country,
            a.condition_type, a.inspection_partner_name, a.gallery_urls, a.starting_bid, a.has_reserve,
            a.reserve_met, a.current_bid, a.bid_count, a.ends_at, a.starts_at, a.status, a.is_demo,
            a.watch_count, a.inspection_type,
            row_number() over (order by %1$s, %2$s, a.id) as sort_rank,
            count(*) over () as total_count
       from public.auctions a
      where true %3$s
      order by %1$s, %2$s, a.id
      limit %4$s offset %5$s',
    v_rank, v_order, v_where,
    least(greatest(coalesce(p_limit, 48), 1), 100),
    greatest(coalesce(p_offset, 0), 0));
end $$;

grant execute on function public.search_auctions(text, text, text, text, int, int) to anon, authenticated;


-- =============================================================================
-- Migration: 0015_seller_withdraw.sql
-- =============================================================================
-- =============================================================================
-- Sellers withdraw their own listings.
-- - Waiting for review (draft) or Scheduled (upcoming): the seller withdraws directly.
-- - Live: the seller can only ask; an admin approves or declines the request.
-- Idempotent: safe to run more than once. No tables, columns or data are dropped.
-- place_bid is not touched.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- auction_private (admin-only table): the reason and the request state.
-- -----------------------------------------------------------------------------
alter table public.auction_private
  add column if not exists withdraw_reason          text,
  add column if not exists withdraw_requested_at    timestamptz,
  add column if not exists withdraw_request_status  text;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.auction_private'::regclass
                  and conname = 'withdraw_request_status_check') then
    alter table public.auction_private add constraint withdraw_request_status_check
      check (withdraw_request_status is null or withdraw_request_status in ('pending', 'approved', 'declined'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.auction_private'::regclass
                  and conname = 'withdraw_reason_length_check') then
    alter table public.auction_private add constraint withdraw_reason_length_check
      check (withdraw_reason is null or char_length(withdraw_reason) <= 1000);
  end if;
end $$;

-- A draft has no start and end time yet. Let a withdrawn listing keep that
-- (before, only drafts and rejected listings could be unscheduled). This
-- replaces the rule, it doesn't remove it: every existing row still passes.
alter table public.auctions drop constraint if exists schedule_valid;
alter table public.auctions add constraint schedule_valid check (
  status::text in ('draft', 'rejected', 'withdrawn')
  or (starts_at is not null and ends_at is not null and ends_at > starts_at)
);

-- A draft withdrawn before review was never public and must stay private:
-- like drafts, only the seller and admins can see it.
alter table public.auctions
  add column if not exists withdrawn_before_review boolean not null default false;

drop policy if exists "public auctions are visible" on public.auctions;
create policy "public auctions are visible" on public.auctions for select
  using (
    (status::text not in ('draft', 'rejected') and not withdrawn_before_review)
    or seller_id = auth.uid()
    or public.is_admin()
  );

-- Admins find pending requests quickly.
create index if not exists auction_private_withdraw_pending_idx
  on public.auction_private (withdraw_requested_at)
  where withdraw_request_status = 'pending';

-- -----------------------------------------------------------------------------
-- seller_withdraw: the seller withdraws a listing that isn't live yet.
-- Errors: NOT_AUTHENTICATED, AUCTION_NOT_FOUND, NOT_OWNER, NOT_WITHDRAWABLE,
-- REASON_TOO_LONG.
-- -----------------------------------------------------------------------------
create or replace function public.seller_withdraw(p_auction_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid    uuid := auth.uid();
  v_seller uuid;
  v_status text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED';
  end if;

  -- Lock the row so the schedule job or an admin can't change it at the same time.
  select seller_id, status::text into v_seller, v_status
    from public.auctions where id = p_auction_id
    for update;
  if not found then
    raise exception 'AUCTION_NOT_FOUND';
  end if;
  if v_seller <> v_uid then
    raise exception 'NOT_OWNER';
  end if;
  if v_status not in ('draft', 'upcoming') then
    raise exception 'NOT_WITHDRAWABLE';
  end if;
  if char_length(v_reason) > 1000 then
    raise exception 'REASON_TOO_LONG';
  end if;

  update public.auctions
     set status = 'withdrawn',
         withdrawn_before_review = (v_status = 'draft')
   where id = p_auction_id;

  insert into public.auction_private (auction_id, withdraw_reason)
  values (p_auction_id, v_reason)
  on conflict (auction_id) do update set withdraw_reason = excluded.withdraw_reason;
end $$;

revoke all on function public.seller_withdraw(uuid, text) from public, anon, authenticated;
grant execute on function public.seller_withdraw(uuid, text) to authenticated;

-- -----------------------------------------------------------------------------
-- seller_request_withdrawal: the seller asks to withdraw a live auction.
-- Errors: NOT_AUTHENTICATED, AUCTION_NOT_FOUND, NOT_OWNER, NOT_LIVE,
-- REASON_LENGTH (20 to 1000 characters), ALREADY_REQUESTED.
-- -----------------------------------------------------------------------------
create or replace function public.seller_request_withdrawal(p_auction_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid     uuid := auth.uid();
  v_seller  uuid;
  v_status  text;
  v_reason  text := btrim(coalesce(p_reason, ''));
  v_pending boolean;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED';
  end if;

  select seller_id, status::text into v_seller, v_status
    from public.auctions where id = p_auction_id
    for update;
  if not found then
    raise exception 'AUCTION_NOT_FOUND';
  end if;
  if v_seller <> v_uid then
    raise exception 'NOT_OWNER';
  end if;
  if v_status <> 'live' then
    raise exception 'NOT_LIVE';
  end if;
  if char_length(v_reason) not between 20 and 1000 then
    raise exception 'REASON_LENGTH';
  end if;

  select coalesce(withdraw_request_status = 'pending', false) into v_pending
    from public.auction_private where auction_id = p_auction_id;
  if coalesce(v_pending, false) then
    raise exception 'ALREADY_REQUESTED';
  end if;

  insert into public.auction_private (auction_id, withdraw_reason, withdraw_requested_at, withdraw_request_status)
  values (p_auction_id, v_reason, now(), 'pending')
  on conflict (auction_id) do update
    set withdraw_reason = excluded.withdraw_reason,
        withdraw_requested_at = excluded.withdraw_requested_at,
        withdraw_request_status = 'pending';
end $$;

revoke all on function public.seller_request_withdrawal(uuid, text) from public, anon, authenticated;
grant execute on function public.seller_request_withdrawal(uuid, text) to authenticated;

-- -----------------------------------------------------------------------------
-- Notifications: tell the seller what an admin decided about their request.
-- -----------------------------------------------------------------------------
-- Replaced only when the current check is missing or doesn't allow every type
-- below, so re-running this file never narrows a list a later migration widened.
do $$
declare
  v_def text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  if v_def is null or exists (
    select 1 from unnest(array['question', 'answer', 'outbid', 'listing_approved', 'listing_rejected',
  'auction_live', 'auction_ended', 'auction_won', 'listing_submitted',
  'watch_ending_soon', 'watch_live', 'inspection_rejected',
  'withdrawal_approved', 'withdrawal_declined']) as t(v)
     where position(quote_literal(t.v) in v_def) = 0
  ) then
    alter table public.notifications drop constraint if exists notifications_type_check;
    alter table public.notifications add constraint notifications_type_check check (type in (
      'question', 'answer', 'outbid', 'listing_approved', 'listing_rejected',
      'auction_live', 'auction_ended', 'auction_won', 'listing_submitted',
      'watch_ending_soon', 'watch_live', 'inspection_rejected',
      'withdrawal_approved', 'withdrawal_declined'
    ));
  end if;
end $$;


-- =============================================================================
-- Migration: 0016_seller_inspection_decision.sql
-- =============================================================================
-- =============================================================================
-- After an admin rejects a dealer inspection report, the seller decides what
-- happens next: upload a new report, or list without an inspection (or withdraw
-- the listing). They have 30 days; a daily job reminds them 7 days before the
-- deadline and withdraws the listing once it has passed.
-- Idempotent: safe to run more than once. No tables, columns or data are dropped.
-- place_bid is not touched.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- auction_private (admin-only table): the pending decision and the outcome.
-- -----------------------------------------------------------------------------
alter table public.auction_private
  add column if not exists seller_decision_required boolean not null default false,
  add column if not exists seller_decision_deadline timestamptz,
  add column if not exists seller_decision          text,
  add column if not exists seller_decision_at       timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.auction_private'::regclass
                  and conname = 'seller_decision_check') then
    alter table public.auction_private add constraint seller_decision_check
      check (seller_decision is null or seller_decision in ('new_report', 'without_inspection'));
  end if;
end $$;

-- The daily job looks these up.
create index if not exists auction_private_decision_due_idx
  on public.auction_private (seller_decision_deadline)
  where seller_decision_required;

-- -----------------------------------------------------------------------------
-- Notifications: the seller's choice (to admins), the reminder and the
-- automatic withdrawal (to the seller).
-- -----------------------------------------------------------------------------
-- Replaced only when the current check is missing or doesn't allow every type
-- below, so re-running this file never narrows a list a later migration widened.
do $$
declare
  v_def text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  if v_def is null or exists (
    select 1 from unnest(array['question', 'answer', 'outbid', 'listing_approved', 'listing_rejected',
  'auction_live', 'auction_ended', 'auction_won', 'listing_submitted',
  'watch_ending_soon', 'watch_live', 'inspection_rejected',
  'withdrawal_approved', 'withdrawal_declined',
  'seller_decided', 'inspection_decision_reminder', 'inspection_decision_expired']) as t(v)
     where position(quote_literal(t.v) in v_def) = 0
  ) then
    alter table public.notifications drop constraint if exists notifications_type_check;
    alter table public.notifications add constraint notifications_type_check check (type in (
      'question', 'answer', 'outbid', 'listing_approved', 'listing_rejected',
      'auction_live', 'auction_ended', 'auction_won', 'listing_submitted',
      'watch_ending_soon', 'watch_live', 'inspection_rejected',
      'withdrawal_approved', 'withdrawal_declined',
      'seller_decided', 'inspection_decision_reminder', 'inspection_decision_expired'
    ));
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- seller_inspection_decision: the seller chooses after a rejected report.
-- Only 'without_inspection' is decided here; 'new_report' needs the new files,
-- so the server saves it together with the upload.
-- Errors: NOT_AUTHENTICATED, AUCTION_NOT_FOUND, NOT_OWNER, NOT_DRAFT,
-- NO_DECISION_NEEDED, NEW_REPORT_NEEDS_UPLOAD, INVALID_DECISION.
-- -----------------------------------------------------------------------------
create or replace function public.seller_inspection_decision(p_auction_id uuid, p_decision text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid      uuid := auth.uid();
  v_seller   uuid;
  v_status   text;
  v_required boolean;
  v_admin    uuid;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED';
  end if;
  if p_decision = 'new_report' then
    raise exception 'NEW_REPORT_NEEDS_UPLOAD';
  end if;
  if p_decision is distinct from 'without_inspection' then
    raise exception 'INVALID_DECISION';
  end if;

  select seller_id, status::text into v_seller, v_status
    from public.auctions where id = p_auction_id
    for update;
  if not found then
    raise exception 'AUCTION_NOT_FOUND';
  end if;
  if v_seller <> v_uid then
    raise exception 'NOT_OWNER';
  end if;
  if v_status <> 'draft' then
    raise exception 'NOT_DRAFT';
  end if;

  select seller_decision_required into v_required
    from public.auction_private where auction_id = p_auction_id
    for update;
  if not coalesce(v_required, false) then
    raise exception 'NO_DECISION_NEEDED';
  end if;

  update public.auction_private
     set seller_decision = 'without_inspection',
         seller_decision_at = now(),
         seller_decision_required = false
   where auction_id = p_auction_id;

  -- Tell every admin (except the seller, if an admin sells).
  for v_admin in select id from public.profiles where role = 'admin' loop
    perform public.notify(v_admin, 'seller_decided', p_auction_id, null, v_uid,
                          jsonb_build_object('decision', 'without_inspection'));
  end loop;
end $$;

revoke all on function public.seller_inspection_decision(uuid, text) from public, anon, authenticated;
grant execute on function public.seller_inspection_decision(uuid, text) to authenticated;

-- -----------------------------------------------------------------------------
-- Daily job: remind the seller 7 days before the deadline (once), and withdraw
-- the listing once the deadline has passed. Drafts only. Returns what it did.
-- -----------------------------------------------------------------------------
create or replace function public.inspection_decision_job()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_row       record;
  v_reminded  int := 0;
  v_withdrawn int := 0;
begin
  -- Reminders: deadline within 7 days, not passed, and not reminded yet.
  for v_row in
    select p.auction_id, a.seller_id, p.seller_decision_deadline
      from public.auction_private p
      join public.auctions a on a.id = p.auction_id
     where p.seller_decision_required
       and a.status::text = 'draft'
       and p.seller_decision_deadline > now()
       and p.seller_decision_deadline <= now() + interval '7 days'
       and not exists (
         select 1 from public.notifications n
          where n.user_id = a.seller_id and n.auction_id = p.auction_id
            and n.type = 'inspection_decision_reminder'
            and n.created_at >= p.seller_decision_deadline - interval '30 days')
  loop
    perform public.notify(v_row.seller_id, 'inspection_decision_reminder', v_row.auction_id, null, null,
                          jsonb_build_object('deadline', v_row.seller_decision_deadline));
    v_reminded := v_reminded + 1;
  end loop;

  -- Deadline passed: withdraw. A draft was never public, so it stays private.
  for v_row in
    select p.auction_id, a.seller_id
      from public.auction_private p
      join public.auctions a on a.id = p.auction_id
     where p.seller_decision_required
       and a.status::text = 'draft'
       and p.seller_decision_deadline <= now()
       for update of a, p
  loop
    update public.auctions
       set status = 'withdrawn', withdrawn_before_review = true
     where id = v_row.auction_id and status::text = 'draft';
    update public.auction_private
       set seller_decision_required = false,
           withdraw_reason = 'No response after the inspection report was rejected'
     where auction_id = v_row.auction_id;
    perform public.notify(v_row.seller_id, 'inspection_decision_expired', v_row.auction_id, null, null);
    v_withdrawn := v_withdrawn + 1;
  end loop;

  return jsonb_build_object('reminded', v_reminded, 'withdrawn', v_withdrawn);
end $$;

revoke all on function public.inspection_decision_job() from public, anon, authenticated;

-- Daily at 06:41 UTC (a job with this name is replaced, not duplicated).
select cron.schedule('inspection-decision-deadlines', '41 6 * * *', $$select public.inspection_decision_job()$$);


-- =============================================================================
-- Migration: 0017_inspected_by_seller.sql
-- =============================================================================
-- =============================================================================
-- Dealer sellers who inspect their own car. An authorised dealer that is also
-- the seller may inspect the car; the badge still applies, but the listing says
-- "Inspected by the selling dealer" instead of implying an independent check.
-- The admin confirms this with a checkbox when accepting the report.
-- Idempotent: safe to run more than once. No tables, columns or data are dropped.
-- place_bid is not touched.
-- =============================================================================

-- What the admin confirmed (admin-only table).
alter table public.auction_private
  add column if not exists inspected_by_seller boolean not null default false;

-- What buyers see. Only the server (service role) sets it: sellers' column
-- grants on auctions don't include it.
alter table public.auctions
  add column if not exists inspected_by_seller boolean not null default false;


-- =============================================================================
-- Migration: 0018_eu_countries.sql
-- =============================================================================
-- =============================================================================
-- Market: all 27 EU countries (DECISIONS.md, point 2). Until now the country
-- type only allowed Estonia, Latvia and Lithuania, so sellers and bidders from
-- other EU countries couldn't complete a profile or list a car.
-- Idempotent: safe to run more than once. Nothing is dropped except the
-- registration_country check, which is replaced straight away by a wider one
-- (every existing row still passes). place_bid is not touched.
--
-- The type keeps its old name (baltic_country): renaming it isn't needed and
-- would touch every function that mentions it.
-- =============================================================================

alter type public.baltic_country add value if not exists 'AT';
alter type public.baltic_country add value if not exists 'BE';
alter type public.baltic_country add value if not exists 'BG';
alter type public.baltic_country add value if not exists 'HR';
alter type public.baltic_country add value if not exists 'CY';
alter type public.baltic_country add value if not exists 'CZ';
alter type public.baltic_country add value if not exists 'DK';
alter type public.baltic_country add value if not exists 'FI';
alter type public.baltic_country add value if not exists 'FR';
alter type public.baltic_country add value if not exists 'DE';
alter type public.baltic_country add value if not exists 'GR';
alter type public.baltic_country add value if not exists 'HU';
alter type public.baltic_country add value if not exists 'IE';
alter type public.baltic_country add value if not exists 'IT';
alter type public.baltic_country add value if not exists 'LU';
alter type public.baltic_country add value if not exists 'MT';
alter type public.baltic_country add value if not exists 'NL';
alter type public.baltic_country add value if not exists 'PL';
alter type public.baltic_country add value if not exists 'PT';
alter type public.baltic_country add value if not exists 'RO';
alter type public.baltic_country add value if not exists 'SK';
alter type public.baltic_country add value if not exists 'SI';
alter type public.baltic_country add value if not exists 'ES';
alter type public.baltic_country add value if not exists 'SE';

-- Where the car is registered: any EU country or outside the EU. 'other_eu'
-- stays valid for listings saved before this migration.
alter table public.auctions drop constraint if exists auctions_registration_country_check;
alter table public.auctions add constraint auctions_registration_country_check
  check (registration_country is null or registration_country in (
    'AT','BE','BG','HR','CY','CZ','DK','EE','FI','FR','DE','GR','HU','IE',
    'IT','LV','LT','LU','MT','NL','PL','PT','RO','SK','SI','ES','SE',
    'other_eu', 'non_eu'));


-- =============================================================================
-- Migration: 0019_admin_two_factor.sql
-- =============================================================================
-- =============================================================================
-- Biddr: admins need two-step verification.
-- is_admin() (used by row-level security and the database functions) is true
-- only when the admin's session has passed two-step verification (the JWT's
-- "aal" claim is "aal2"). An admin signed in with only Google or email is
-- treated like any member until they enter the code from their authenticator.
-- Idempotent: safe to run more than once. Nothing is dropped. place_bid is not touched.
-- =============================================================================

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
     and exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;


-- =============================================================================
-- Migration: 0020_history_reports.sql
-- =============================================================================
-- =============================================================================
-- Biddr: vehicle history reports from carVertical.
-- Sellers can optionally add their own carVertical report (files in the private
-- inspection-uploads bucket and/or a carVertical share link). An admin checks it
-- during listing review with a checklist; once accepted, the listing shows a
-- "History report" badge and a short summary written by the admin. The report
-- link is public only if the seller allowed sharing.
--
-- Idempotent: safe to run more than once. No tables, columns or data are
-- dropped. place_bid is not touched.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- auction_private (admin-only): what the seller provided and the admin's review.
-- -----------------------------------------------------------------------------
alter table public.auction_private
  add column if not exists history_report_provided      boolean,
  add column if not exists history_report_paths         jsonb not null default '[]'::jsonb,
  add column if not exists history_report_link          text,
  add column if not exists history_report_share_allowed boolean not null default false,
  add column if not exists history_review_status        text,
  add column if not exists history_review_note          text,
  add column if not exists history_reviewed_by          uuid references auth.users (id) on delete set null,
  add column if not exists history_reviewed_at          timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.auction_private'::regclass
                  and conname = 'history_review_status_check') then
    alter table public.auction_private add constraint history_review_status_check
      check (history_review_status is null or history_review_status in ('pending', 'accepted', 'rejected'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.auction_private'::regclass
                  and conname = 'history_report_paths_array_check') then
    alter table public.auction_private add constraint history_report_paths_array_check
      check (jsonb_typeof(history_report_paths) = 'array' and jsonb_array_length(history_report_paths) <= 10);
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.auction_private'::regclass
                  and conname = 'history_report_link_check') then
    alter table public.auction_private add constraint history_report_link_check
      check (history_report_link is null
             or history_report_link ~* '^https://([a-z0-9-]+\.)*carvertical\.com(/[^\s]*)?$');
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- auctions (public): what buyers see. Only admins set these (through the
-- server); the sellers' column grants don't include them.
-- -----------------------------------------------------------------------------
alter table public.auctions
  add column if not exists history_report_verified    boolean not null default false,
  add column if not exists history_report_public_link text,
  add column if not exists history_summary            jsonb not null default '[]'::jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.auctions'::regclass
                  and conname = 'auctions_history_summary_check') then
    alter table public.auctions add constraint auctions_history_summary_check
      check (jsonb_typeof(history_summary) = 'array' and jsonb_array_length(history_summary) <= 8);
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.auctions'::regclass
                  and conname = 'auctions_history_public_link_check') then
    alter table public.auctions add constraint auctions_history_public_link_check
      check (history_report_public_link is null
             or history_report_public_link ~* '^https://([a-z0-9-]+\.)*carvertical\.com(/[^\s]*)?$');
  end if;
end $$;

-- Each summary line is at most 200 characters (a check constraint can't use a
-- subquery, so a small immutable helper does the work).
create or replace function public.history_summary_valid(p jsonb)
returns boolean language sql immutable as $$
  select coalesce(bool_and(jsonb_typeof(e) = 'string' and char_length(e #>> '{}') between 1 and 200), true)
    from jsonb_array_elements(p) as e;
$$;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.auctions'::regclass
                  and conname = 'auctions_history_summary_lines_check') then
    alter table public.auctions add constraint auctions_history_summary_lines_check
      check (public.history_summary_valid(history_summary));
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- Notifications: tell the seller when their history report wasn't accepted.
-- Replaced only when the current check is missing or doesn't allow every type
-- below, so re-running this file never narrows a list a later migration widened.
-- -----------------------------------------------------------------------------
do $$
declare
  v_def text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  if v_def is null or exists (
    select 1 from unnest(array['question', 'answer', 'outbid', 'listing_approved', 'listing_rejected',
      'auction_live', 'auction_ended', 'auction_won', 'listing_submitted',
      'watch_ending_soon', 'watch_live', 'inspection_rejected',
      'withdrawal_approved', 'withdrawal_declined',
      'seller_decided', 'inspection_decision_reminder', 'inspection_decision_expired',
      'history_report_rejected']) as t(v)
     where position(quote_literal(t.v) in v_def) = 0
  ) then
    alter table public.notifications drop constraint if exists notifications_type_check;
    alter table public.notifications add constraint notifications_type_check check (type in (
      'question', 'answer', 'outbid', 'listing_approved', 'listing_rejected',
      'auction_live', 'auction_ended', 'auction_won', 'listing_submitted',
      'watch_ending_soon', 'watch_live', 'inspection_rejected',
      'withdrawal_approved', 'withdrawal_declined',
      'seller_decided', 'inspection_decision_reminder', 'inspection_decision_expired',
      'history_report_rejected'
    ));
  end if;
end $$;


-- =============================================================================
-- Migration: 0021_payments_scheduling.sql
-- =============================================================================
-- =============================================================================
-- Biddr: payments plumbing for Stripe.
-- 1. stripe_events: every Stripe webhook event, stored by id, so each is handled
--    once (Stripe retries and may send duplicates) and failures are visible.
-- 2. call_app_job(): lets pg_cron call the site's protected job routes through
--    pg_net, with the CRON_SECRET bearer header. The site URL and the secret are
--    read from Supabase Vault (secrets "biddr_site_url" and "biddr_cron_secret");
--    until both exist the job does nothing. Vercel's plan may only allow a daily
--    cron, so this runs the card-hold release every 5 minutes instead.
--
-- Idempotent: safe to run more than once. Nothing is dropped. place_bid is not touched.
-- =============================================================================

create extension if not exists pg_net with schema extensions;

-- -----------------------------------------------------------------------------
-- Stripe webhook events (service role only).
-- -----------------------------------------------------------------------------
create table if not exists public.stripe_events (
  id                text primary key,             -- Stripe's event id (evt_…)
  type              text not null,
  payment_intent_id text,
  auction_id        uuid,
  status            text not null default 'processing',
  error             text,
  received_at       timestamptz not null default now(),
  processed_at      timestamptz
);

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.stripe_events'::regclass
                  and conname = 'stripe_events_status_check') then
    alter table public.stripe_events add constraint stripe_events_status_check
      check (status in ('processing', 'processed', 'failed'));
  end if;
end $$;

create index if not exists stripe_events_auction_idx on public.stripe_events (auction_id, received_at desc);
create index if not exists stripe_events_pi_idx on public.stripe_events (payment_intent_id);

alter table public.stripe_events enable row level security;
revoke all on public.stripe_events from anon, authenticated;
grant all on public.stripe_events to service_role;

-- -----------------------------------------------------------------------------
-- call_app_job(path): GET <site URL><path> with "Authorization: Bearer <CRON_SECRET>".
-- -----------------------------------------------------------------------------
create or replace function public.call_app_job(p_path text)
returns bigint language plpgsql security definer set search_path = public, extensions as $$
declare
  v_url    text;
  v_secret text;
begin
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'biddr_site_url' limit 1;
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'biddr_cron_secret' limit 1;
  if v_url is null or v_secret is null or p_path !~ '^/api/[a-z0-9/_-]+$' then
    return null; -- not configured yet (or a bad path): do nothing
  end if;
  return net.http_get(
    url := rtrim(v_url, '/') || p_path,
    headers := jsonb_build_object('Authorization', 'Bearer ' || v_secret),
    timeout_milliseconds := 30000
  );
end $$;

revoke all on function public.call_app_job(text) from public, anon, authenticated;

-- Every 5 minutes: release card holds on closed and withdrawn auctions
-- (a job with this name is replaced, not duplicated).
select cron.schedule('release-card-holds', '*/5 * * * *', $$select public.call_app_job('/api/stripe/release')$$);


-- =============================================================================
-- Migration: 0022_buyer_payments.sql
-- =============================================================================
-- =============================================================================
-- Biddr: the winner pays the buyer's premium (5% of the winning bid, at least
-- €350, at most €3,500: buyers_premium()). The car itself is paid directly to the
-- seller, outside Biddr.
--
-- buyer_payments: one row per sold auction, created when the auction becomes
-- 'sold'. The server's settlement job (/api/stripe/settle, called right away and
-- every 5 minutes by pg_cron through call_app_job) captures up to €500 from the
-- winner's card hold and charges any remainder to the saved card.
-- Winner and seller can read their own row; nobody writes from the browser.
--
-- Idempotent: safe to run more than once. Nothing is dropped. place_bid is not touched.
-- =============================================================================

create table if not exists public.buyer_payments (
  id                          uuid primary key default gen_random_uuid(),
  auction_id                  uuid not null unique references public.auctions (id) on delete cascade,
  winner_id                   uuid not null references public.profiles (id),
  seller_id                   uuid not null references public.profiles (id),
  winning_bid                 integer not null check (winning_bid > 0),
  premium_amount              integer not null check (premium_amount > 0),
  hold_payment_intent_id      text,
  captured_from_hold          integer,               -- euros; null until the hold was tried
  remainder_payment_intent_id text,
  status                      text not null default 'pending',
  due_at                      timestamptz,
  paid_at                     timestamptz,
  failure_reason              text,
  receipt_url                 text,
  attempts                    integer not null default 0,
  last_attempt_at             timestamptz,
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.buyer_payments'::regclass
                  and conname = 'buyer_payments_status_check') then
    alter table public.buyer_payments add constraint buyer_payments_status_check
      check (status in ('pending', 'paid', 'action_required', 'failed', 'refunded', 'cancelled'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.buyer_payments'::regclass
                  and conname = 'buyer_payments_captured_check') then
    alter table public.buyer_payments add constraint buyer_payments_captured_check
      check (captured_from_hold is null or (captured_from_hold >= 0 and captured_from_hold <= premium_amount));
  end if;
end $$;

create index if not exists buyer_payments_status_idx on public.buyer_payments (status, created_at);
create index if not exists buyer_payments_winner_idx on public.buyer_payments (winner_id);
create index if not exists buyer_payments_seller_idx on public.buyer_payments (seller_id);

drop trigger if exists buyer_payments_touch on public.buyer_payments;
create trigger buyer_payments_touch before update on public.buyer_payments
  for each row execute function public.touch_updated_at();

alter table public.buyer_payments enable row level security;
revoke all on public.buyer_payments from anon, authenticated;
grant select on public.buyer_payments to authenticated;
grant all on public.buyer_payments to service_role;

drop policy if exists "winner and seller read their payment" on public.buyer_payments;
create policy "winner and seller read their payment" on public.buyer_payments
  for select to authenticated using (winner_id = auth.uid() or seller_id = auth.uid());

-- -----------------------------------------------------------------------------
-- A sold auction gets its payment row (not demo listings: no real card is ever
-- asked for). Then the settlement job is called straight away; pg_cron retries it.
-- -----------------------------------------------------------------------------
create or replace function public.buyer_payment_on_sold()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_hold text;
begin
  if new.is_demo or new.status::text <> 'sold' or old.status::text = 'sold'
     or new.leading_bidder_id is null or coalesce(new.current_bid, 0) <= 0 then
    return null;
  end if;
  select stripe_payment_intent_id into v_hold
    from public.bid_holds
   where auction_id = new.id and user_id = new.leading_bidder_id and status::text in ('authorized', 'captured')
   order by created_at desc limit 1;
  insert into public.buyer_payments (auction_id, winner_id, seller_id, winning_bid, premium_amount, hold_payment_intent_id)
  values (new.id, new.leading_bidder_id, new.seller_id, new.current_bid, public.buyers_premium(new.current_bid), v_hold)
  on conflict (auction_id) do nothing;
  perform public.call_app_job('/api/stripe/settle');
  return null;
end $$;

drop trigger if exists buyer_payment_on_sold on public.auctions;
create trigger buyer_payment_on_sold
  after update of status on public.auctions
  for each row execute function public.buyer_payment_on_sold();

-- Retry pending settlements every 5 minutes (a job with this name is replaced, not duplicated).
select cron.schedule('settle-buyer-payments', '2-59/5 * * * *', $$select public.call_app_job('/api/stripe/settle')$$);

-- -----------------------------------------------------------------------------
-- Notifications: premium due (winner), premium paid (winner and seller),
-- premium charge failed (admins). Widen-only, as in earlier migrations.
-- -----------------------------------------------------------------------------
do $$
declare
  v_def text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  if v_def is null or exists (
    select 1 from unnest(array['question', 'answer', 'outbid', 'listing_approved', 'listing_rejected',
      'auction_live', 'auction_ended', 'auction_won', 'listing_submitted',
      'watch_ending_soon', 'watch_live', 'inspection_rejected',
      'withdrawal_approved', 'withdrawal_declined',
      'seller_decided', 'inspection_decision_reminder', 'inspection_decision_expired',
      'history_report_rejected', 'premium_due', 'premium_paid', 'premium_failed']) as t(v)
     where position(quote_literal(t.v) in v_def) = 0
  ) then
    alter table public.notifications drop constraint if exists notifications_type_check;
    alter table public.notifications add constraint notifications_type_check check (type in (
      'question', 'answer', 'outbid', 'listing_approved', 'listing_rejected',
      'auction_live', 'auction_ended', 'auction_won', 'listing_submitted',
      'watch_ending_soon', 'watch_live', 'inspection_rejected',
      'withdrawal_approved', 'withdrawal_declined',
      'seller_decided', 'inspection_decision_reminder', 'inspection_decision_expired',
      'history_report_rejected', 'premium_due', 'premium_paid', 'premium_failed'
    ));
  end if;
end $$;


-- =============================================================================
-- Migration: 0023_car_makes.sql
-- =============================================================================
-- 0023: Complete car make list.
-- The list itself lives in the app (lib/data/car-makes.ts). The database only records
-- whether a seller entered a make that isn't in it ("Other"), so admins see the
-- suggestion on the listing and get a notification. Existing listings keep their make
-- text and count as listed makes (make_other = false).
-- Idempotent: safe to run more than once. Nothing is dropped except the notification
-- type check, which is replaced by a wider one.

-- -----------------------------------------------------------------------------
-- auctions.make_other: set by the server when the listing is submitted (not in the
-- seller's column grant), changed by admins in the listing editor.
-- -----------------------------------------------------------------------------
alter table public.auctions add column if not exists make_other boolean not null default false;

comment on column public.auctions.make_other is
  'True when the seller chose "Other" because the make is not in lib/data/car-makes.ts.';

-- -----------------------------------------------------------------------------
-- Notifications: "New make suggested: <name>" for admins. Widen-only, as in earlier
-- migrations.
-- -----------------------------------------------------------------------------
do $$
declare
  v_def text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  if v_def is null or exists (
    select 1 from unnest(array['question', 'answer', 'outbid', 'listing_approved', 'listing_rejected',
      'auction_live', 'auction_ended', 'auction_won', 'listing_submitted',
      'watch_ending_soon', 'watch_live', 'inspection_rejected',
      'withdrawal_approved', 'withdrawal_declined',
      'seller_decided', 'inspection_decision_reminder', 'inspection_decision_expired',
      'history_report_rejected', 'premium_due', 'premium_paid', 'premium_failed',
      'make_suggested']) as t(v)
     where position(quote_literal(t.v) in v_def) = 0
  ) then
    alter table public.notifications drop constraint if exists notifications_type_check;
    alter table public.notifications add constraint notifications_type_check check (type in (
      'question', 'answer', 'outbid', 'listing_approved', 'listing_rejected',
      'auction_live', 'auction_ended', 'auction_won', 'listing_submitted',
      'watch_ending_soon', 'watch_live', 'inspection_rejected',
      'withdrawal_approved', 'withdrawal_declined',
      'seller_decided', 'inspection_decision_reminder', 'inspection_decision_expired',
      'history_report_rejected', 'premium_due', 'premium_paid', 'premium_failed',
      'make_suggested'
    ));
  end if;
end $$;


-- =============================================================================
-- Migration: 0024_invoices.sql
-- =============================================================================
-- 0024: Invoices for the buyer's premium.
-- One invoice per paid premium, and one credit note if it is refunded. Numbers run
-- BID-<year>-00001, BID-<year>-00002, ... per calendar year (Tallinn time), in one
-- series shared by invoices and credit notes, with no gaps: a number is taken in the
-- same transaction that saves the invoice. Each invoice keeps a snapshot of what was
-- printed on it (Biddr's details, the buyer, the car, the amounts and VAT), and can't
-- be changed or deleted afterwards; a refund gets a credit note instead.
-- The winner reads their own invoices; everything else is server-side (service role).
-- Idempotent: safe to run more than once. Nothing is dropped.

create table if not exists public.invoice_counters (
  year        int primary key,
  last_number int not null default 0
);
alter table public.invoice_counters enable row level security;
revoke all on public.invoice_counters from anon, authenticated;

create table if not exists public.invoices (
  id                  uuid primary key default gen_random_uuid(),
  number              text not null unique,
  kind                text not null check (kind in ('invoice', 'credit_note')),
  -- No foreign keys to payments, auctions or users: an invoice must outlive them.
  buyer_payment_id    uuid not null,
  auction_id          uuid not null,
  buyer_id            uuid not null,
  credited_invoice_id uuid references public.invoices (id),
  issued_at           timestamptz not null default now(),
  currency            text not null default 'EUR' check (currency = 'EUR'),
  -- Cents. The premium includes VAT: net + vat = total. Credit notes are negative.
  total_cents         bigint not null,
  net_cents           bigint not null,
  vat_cents           bigint not null,
  vat_rate            numeric(5, 2) not null check (vat_rate >= 0 and vat_rate < 100),
  -- The country whose VAT applies (where the car is), ISO code.
  vat_country         text not null check (vat_country ~ '^[A-Z]{2}$'),
  -- What the document shows: issuer, buyer, line, payments, references.
  details             jsonb not null default '{}'::jsonb,
  created_at          timestamptz not null default now(),
  constraint invoices_amounts_add_up check (net_cents + vat_cents = total_cents),
  constraint invoices_sign check (
    (kind = 'invoice' and total_cents > 0 and credited_invoice_id is null)
    or (kind = 'credit_note' and total_cents < 0 and credited_invoice_id is not null)
  )
);

create unique index if not exists invoices_one_per_payment on public.invoices (buyer_payment_id, kind);
create index if not exists invoices_buyer_idx on public.invoices (buyer_id, issued_at desc);
create index if not exists invoices_issued_idx on public.invoices (issued_at desc);

alter table public.invoices enable row level security;
revoke all on public.invoices from anon, authenticated;
grant select on public.invoices to authenticated;

drop policy if exists "buyers read their invoices" on public.invoices;
create policy "buyers read their invoices" on public.invoices
  for select to authenticated using (buyer_id = auth.uid());

-- Issued invoices are final.
create or replace function public.invoices_immutable()
returns trigger language plpgsql set search_path = public as $$
begin
  raise exception 'Invoices can''t be changed or deleted. Issue a credit note instead.';
end $$;

drop trigger if exists invoices_immutable on public.invoices;
create trigger invoices_immutable
  before update or delete on public.invoices
  for each row execute function public.invoices_immutable();

-- -----------------------------------------------------------------------------
-- issue_invoice: takes the next number and saves the invoice in one transaction.
-- Idempotent per (payment, kind): a second call returns the invoice already issued.
-- -----------------------------------------------------------------------------
create or replace function public.issue_invoice(
  p_kind text,
  p_buyer_payment_id uuid,
  p_auction_id uuid,
  p_buyer_id uuid,
  p_credited_invoice_id uuid,
  p_total_cents bigint,
  p_net_cents bigint,
  p_vat_cents bigint,
  p_vat_rate numeric,
  p_vat_country text,
  p_details jsonb
) returns public.invoices
language plpgsql security definer set search_path = public as $$
declare
  v_invoice public.invoices;
  v_year int := extract(year from (now() at time zone 'Europe/Tallinn'))::int;
  v_n int;
begin
  -- One caller at a time per payment and kind.
  perform pg_advisory_xact_lock(hashtextextended(p_buyer_payment_id::text || ':' || p_kind, 0));

  select * into v_invoice from public.invoices
   where buyer_payment_id = p_buyer_payment_id and kind = p_kind;
  if found then
    return v_invoice;
  end if;

  insert into public.invoice_counters (year, last_number) values (v_year, 1)
  on conflict (year) do update set last_number = public.invoice_counters.last_number + 1
  returning last_number into v_n;

  insert into public.invoices (
    number, kind, buyer_payment_id, auction_id, buyer_id, credited_invoice_id,
    total_cents, net_cents, vat_cents, vat_rate, vat_country, details
  ) values (
    'BID-' || v_year || '-' || lpad(v_n::text, 5, '0'), p_kind, p_buyer_payment_id, p_auction_id,
    p_buyer_id, p_credited_invoice_id, p_total_cents, p_net_cents, p_vat_cents, p_vat_rate,
    p_vat_country, coalesce(p_details, '{}'::jsonb)
  ) returning * into v_invoice;

  return v_invoice;
end $$;

revoke all on function public.issue_invoice(text, uuid, uuid, uuid, uuid, bigint, bigint, bigint, numeric, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.issue_invoice(text, uuid, uuid, uuid, uuid, bigint, bigint, bigint, numeric, text, jsonb)
  to service_role;


-- =============================================================================
-- Migration: 0025_buyer_did_not_pay.sql
-- =============================================================================
-- =============================================================================
-- 0025: When the winner doesn't pay the buyer's premium (DECISIONS.md point 12).
--
-- - buyer_payments: status 'unpaid' ("Buyer didn't pay": 72 hours passed), a
--   reminder 24 hours before the deadline, and sale_completed_at (the seller
--   confirms the car was paid and handed over). An auction can now have more than
--   one payment row, but only one active one: the first winner's 'unpaid' row
--   stays, and a second-chance buyer gets a new row.
-- - profiles.bidding_blocked_at / bidding_block_reason: a winner who didn't pay
--   can't bid (no new card holds, no new bids). Only admins lift it. Members can't
--   read or change these columns (no column grant); bidder_status() tells the
--   member themselves.
-- - second_chance_offers: the seller offers the car to the next bidder at that
--   bidder's last bid; 48 hours to accept and pay.
-- - auctions.relisted_from: a new draft listing made from an unpaid sale.
--
-- Idempotent: safe to run more than once. No tables, columns or data are dropped.
-- One constraint is replaced: buyer_payments.auction_id was unique; it becomes
-- "one active payment per auction" (a partial unique index). place_bid is not touched.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- buyer_payments
-- -----------------------------------------------------------------------------
alter table public.buyer_payments add column if not exists reminder_sent_at timestamptz;
alter table public.buyer_payments add column if not exists unpaid_at timestamptz;
alter table public.buyer_payments add column if not exists sale_completed_at timestamptz;
alter table public.buyer_payments add column if not exists second_chance_offer_id uuid;

do $$
declare
  v_def text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.buyer_payments'::regclass and conname = 'buyer_payments_status_check';
  if v_def is null or position('''unpaid''' in v_def) = 0 then
    alter table public.buyer_payments drop constraint if exists buyer_payments_status_check;
    alter table public.buyer_payments add constraint buyer_payments_status_check
      check (status in ('pending', 'paid', 'action_required', 'failed', 'refunded', 'cancelled', 'unpaid'));
  end if;
end $$;

-- One active payment per auction (was: one payment per auction).
alter table public.buyer_payments drop constraint if exists buyer_payments_auction_id_key;
create unique index if not exists buyer_payments_one_active
  on public.buyer_payments (auction_id) where status not in ('unpaid', 'cancelled');
create index if not exists buyer_payments_auction_idx on public.buyer_payments (auction_id, created_at desc);
create index if not exists buyer_payments_due_idx on public.buyer_payments (due_at) where status in ('action_required', 'failed');

-- The sold-auction trigger: "on conflict (auction_id)" needed the old constraint.
create or replace function public.buyer_payment_on_sold()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_hold text;
begin
  if new.is_demo or new.status::text <> 'sold' or old.status::text = 'sold'
     or new.leading_bidder_id is null or coalesce(new.current_bid, 0) <= 0 then
    return null;
  end if;
  if exists (select 1 from public.buyer_payments where auction_id = new.id) then
    return null;
  end if;
  select stripe_payment_intent_id into v_hold
    from public.bid_holds
   where auction_id = new.id and user_id = new.leading_bidder_id and status::text in ('authorized', 'captured')
   order by created_at desc limit 1;
  insert into public.buyer_payments (auction_id, winner_id, seller_id, winning_bid, premium_amount, hold_payment_intent_id)
  values (new.id, new.leading_bidder_id, new.seller_id, new.current_bid, public.buyers_premium(new.current_bid), v_hold);
  perform public.call_app_job('/api/stripe/settle');
  return null;
end $$;

-- -----------------------------------------------------------------------------
-- Second-chance offers
-- -----------------------------------------------------------------------------
create table if not exists public.second_chance_offers (
  id                  uuid primary key default gen_random_uuid(),
  auction_id          uuid not null references public.auctions (id) on delete cascade,
  original_payment_id uuid not null references public.buyer_payments (id) on delete cascade,
  bidder_id           uuid not null references public.profiles (id),
  seller_id           uuid not null references public.profiles (id),
  amount              integer not null check (amount > 0),        -- euros: the bidder's last bid
  premium_amount      integer not null check (premium_amount > 0),
  status              text not null default 'pending'
                      check (status in ('pending', 'accepted', 'declined', 'expired', 'paid')),
  expires_at          timestamptz not null,
  responded_at        timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create unique index if not exists second_chance_one_open
  on public.second_chance_offers (auction_id) where status in ('pending', 'accepted');
create unique index if not exists second_chance_once_per_bidder
  on public.second_chance_offers (auction_id, bidder_id);
create index if not exists second_chance_bidder_idx on public.second_chance_offers (bidder_id, status);
create index if not exists second_chance_expiry_idx on public.second_chance_offers (expires_at) where status = 'pending';

drop trigger if exists second_chance_offers_touch on public.second_chance_offers;
create trigger second_chance_offers_touch before update on public.second_chance_offers
  for each row execute function public.touch_updated_at();

alter table public.second_chance_offers enable row level security;
revoke all on public.second_chance_offers from anon, authenticated;
grant select on public.second_chance_offers to authenticated;
grant all on public.second_chance_offers to service_role;

drop policy if exists "bidder and seller read their offer" on public.second_chance_offers;
create policy "bidder and seller read their offer" on public.second_chance_offers
  for select to authenticated using (bidder_id = auth.uid() or seller_id = auth.uid());

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.buyer_payments'::regclass
                  and conname = 'buyer_payments_second_chance_fkey') then
    alter table public.buyer_payments add constraint buyer_payments_second_chance_fkey
      foreign key (second_chance_offer_id) references public.second_chance_offers (id) on delete set null;
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- Relisting: a new draft made from a sale the buyer didn't pay for (one per sale).
-- -----------------------------------------------------------------------------
alter table public.auctions add column if not exists relisted_from uuid references public.auctions (id) on delete set null;
create unique index if not exists auctions_relisted_from_uidx on public.auctions (relisted_from) where relisted_from is not null;

-- -----------------------------------------------------------------------------
-- Blocked bidders
-- -----------------------------------------------------------------------------
alter table public.profiles add column if not exists bidding_blocked_at timestamptz;
alter table public.profiles add column if not exists bidding_block_reason text;
create index if not exists profiles_blocked_idx on public.profiles (bidding_blocked_at) where bidding_blocked_at is not null;

create or replace function public.bidder_blocked(p_user uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select bidding_blocked_at is not null from public.profiles where id = p_user), false);
$$;
revoke all on function public.bidder_blocked(uuid) from public, anon, authenticated;
grant execute on function public.bidder_blocked(uuid) to service_role;

-- What the signed-in user still needs before bidding; now also whether they're blocked.
create or replace function public.bidder_status()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_reason text;
  v_blocked timestamptz;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'P0001';
  end if;
  select bidding_blocked_at, bidding_block_reason into v_blocked, v_reason from public.profiles where id = v_uid;
  return jsonb_build_object(
    'profile_complete', public.bidder_profile_complete(v_uid),
    'terms_accepted',   public.bidder_terms_accepted(v_uid),
    'current_version',  public.current_bidding_terms_version(),
    'blocked',          v_blocked is not null,
    'blocked_reason',   case when v_blocked is not null then v_reason end
  );
end $$;
revoke all on function public.bidder_status() from public, anon;
grant execute on function public.bidder_status() to authenticated;

-- Bids: also refused for a blocked bidder (the bids trigger, not place_bid).
create or replace function public.bids_require_bidder()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  if not public.bidder_profile_complete(new.bidder_id) then
    raise exception 'PROFILE_INCOMPLETE' using errcode = 'P0001';
  end if;
  if not public.bidder_terms_accepted(new.bidder_id) then
    raise exception 'TERMS_NOT_ACCEPTED' using errcode = 'P0001';
  end if;
  if public.bidder_blocked(new.bidder_id) then
    raise exception 'BIDDING_BLOCKED' using errcode = 'P0001';
  end if;
  return new;
end $$;

-- -----------------------------------------------------------------------------
-- Notifications. Widen-only, as in earlier migrations.
-- -----------------------------------------------------------------------------
do $$
declare
  v_def text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  if v_def is null or exists (
    select 1 from unnest(array['question', 'answer', 'outbid', 'listing_approved', 'listing_rejected',
      'auction_live', 'auction_ended', 'auction_won', 'listing_submitted',
      'watch_ending_soon', 'watch_live', 'inspection_rejected',
      'withdrawal_approved', 'withdrawal_declined',
      'seller_decided', 'inspection_decision_reminder', 'inspection_decision_expired',
      'history_report_rejected', 'premium_due', 'premium_paid', 'premium_failed',
      'make_suggested', 'premium_reminder', 'premium_unpaid', 'buyer_did_not_pay',
      'second_chance_offer', 'second_chance_closed', 'bidding_unblocked']) as t(v)
     where position(quote_literal(t.v) in v_def) = 0
  ) then
    alter table public.notifications drop constraint if exists notifications_type_check;
    alter table public.notifications add constraint notifications_type_check check (type in (
      'question', 'answer', 'outbid', 'listing_approved', 'listing_rejected',
      'auction_live', 'auction_ended', 'auction_won', 'listing_submitted',
      'watch_ending_soon', 'watch_live', 'inspection_rejected',
      'withdrawal_approved', 'withdrawal_declined',
      'seller_decided', 'inspection_decision_reminder', 'inspection_decision_expired',
      'history_report_rejected', 'premium_due', 'premium_paid', 'premium_failed',
      'make_suggested', 'premium_reminder', 'premium_unpaid', 'buyer_did_not_pay',
      'second_chance_offer', 'second_chance_closed', 'bidding_unblocked'
    ));
  end if;
end $$;


-- =============================================================================
-- Migration: 0026_messages_reports.sql
-- =============================================================================
-- =============================================================================
-- 0026: Messages between buyer and seller after a sale, and "Report a problem"
-- (DECISIONS.md point 13).
--
-- - conversations: one per paid sale (buyer_payments.status = 'paid'), created by a
--   trigger when the premium is paid. Only the buyer and the seller read it.
-- - messages: text only, 1–2,000 characters, never edited or deleted (they're the
--   record if there's a dispute). Sent only through send_message(), which checks
--   the sender is a party, the conversation isn't read-only yet (30 days after
--   "Sale completed", or 60 days after the premium was paid), and a limit of 30
--   messages per 10 minutes. One "new message" notification per conversation until
--   it's read. Biddr's support can post too (sender_role 'support', server only).
-- - sale_reports: a problem reported by the buyer or the seller; admins review it.
--   Only the reporter reads their report. Admins see the conversation only while a
--   report on it is open, and each view is logged in admin_actions (by the app).
-- - profiles.selling_blocked_at / selling_block_reason: an admin can stop a member
--   from submitting cars (bidding blocks are 0025). No member access to these columns.
-- - Conversations are deleted 3 years after the sale (daily pg_cron job).
--
-- Idempotent: safe to run more than once. Nothing is dropped. place_bid is not touched.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Conversations
-- -----------------------------------------------------------------------------
create table if not exists public.conversations (
  id                  uuid primary key default gen_random_uuid(),
  auction_id          uuid not null references public.auctions (id) on delete cascade,
  buyer_payment_id    uuid not null unique references public.buyer_payments (id) on delete cascade,
  buyer_id            uuid not null references public.profiles (id),
  seller_id           uuid not null references public.profiles (id),
  last_message_at     timestamptz,
  buyer_last_read_at  timestamptz,
  seller_last_read_at timestamptz,
  created_at          timestamptz not null default now()
);
create index if not exists conversations_buyer_idx on public.conversations (buyer_id, last_message_at desc);
create index if not exists conversations_seller_idx on public.conversations (seller_id, last_message_at desc);

alter table public.conversations enable row level security;
revoke all on public.conversations from anon, authenticated;
grant select on public.conversations to authenticated;
grant all on public.conversations to service_role;
drop policy if exists "parties read their conversation" on public.conversations;
create policy "parties read their conversation" on public.conversations
  for select to authenticated using (buyer_id = auth.uid() or seller_id = auth.uid());

create table if not exists public.messages (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  sender_id       uuid references public.profiles (id),
  sender_role     text not null check (sender_role in ('buyer', 'seller', 'support')),
  body            text not null check (char_length(body) between 1 and 2000),
  created_at      timestamptz not null default now()
);
create index if not exists messages_conversation_idx on public.messages (conversation_id, created_at);
create index if not exists messages_sender_idx on public.messages (sender_id, created_at desc);

alter table public.messages enable row level security;
revoke all on public.messages from anon, authenticated;
grant select on public.messages to authenticated;
grant all on public.messages to service_role;
drop policy if exists "parties read their messages" on public.messages;
create policy "parties read their messages" on public.messages
  for select to authenticated using (
    exists (select 1 from public.conversations c
             where c.id = conversation_id and (c.buyer_id = auth.uid() or c.seller_id = auth.uid()))
  );

-- Messages are a record: never changed or deleted one by one (deleting a whole
-- conversation, e.g. after 3 years, still works through the cascade).
create or replace function public.messages_immutable()
returns trigger language plpgsql set search_path = public as $$
begin
  raise exception 'Messages can''t be changed.';
end $$;
drop trigger if exists messages_immutable on public.messages;
create trigger messages_immutable before update on public.messages
  for each row execute function public.messages_immutable();

-- Live updates in the conversation (Realtime respects the select policy).
do $$
begin
  if not exists (select 1 from pg_publication_tables
                  where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'messages') then
    alter publication supabase_realtime add table public.messages;
  end if;
end $$;

-- A conversation opens when the premium is paid (and for sales already paid).
create or replace function public.conversation_on_paid()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'paid' then
    insert into public.conversations (auction_id, buyer_payment_id, buyer_id, seller_id)
    values (new.auction_id, new.id, new.winner_id, new.seller_id)
    on conflict (buyer_payment_id) do nothing;
  end if;
  return null;
end $$;
drop trigger if exists conversation_on_paid on public.buyer_payments;
create trigger conversation_on_paid
  after insert or update of status on public.buyer_payments
  for each row execute function public.conversation_on_paid();

insert into public.conversations (auction_id, buyer_payment_id, buyer_id, seller_id)
select auction_id, id, winner_id, seller_id from public.buyer_payments where status = 'paid'
on conflict (buyer_payment_id) do nothing;

-- When a conversation becomes read-only: 30 days after "Sale completed", otherwise
-- 60 days after the premium was paid.
create or replace function public.conversation_read_only_at(p_conversation uuid)
returns timestamptz language sql stable security definer set search_path = public as $$
  select coalesce(p.sale_completed_at + interval '30 days', coalesce(p.paid_at, c.created_at) + interval '60 days')
    from public.conversations c join public.buyer_payments p on p.id = c.buyer_payment_id
   where c.id = p_conversation;
$$;
revoke all on function public.conversation_read_only_at(uuid) from public, anon;
grant execute on function public.conversation_read_only_at(uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- send_message: the only way a member writes a message.
-- -----------------------------------------------------------------------------
create or replace function public.send_message(p_conversation uuid, p_body text)
returns public.messages
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_conv public.conversations;
  v_role text;
  v_body text := btrim(coalesce(p_body, ''));
  v_msg public.messages;
  v_other uuid;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'P0001';
  end if;
  select * into v_conv from public.conversations where id = p_conversation;
  if not found or (v_conv.buyer_id <> v_uid and v_conv.seller_id <> v_uid) then
    raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.buyer_payments where id = v_conv.buyer_payment_id and status = 'paid') then
    raise exception 'CONVERSATION_CLOSED' using errcode = 'P0001';
  end if;
  if public.conversation_read_only_at(p_conversation) <= now() then
    raise exception 'CONVERSATION_READ_ONLY' using errcode = 'P0001';
  end if;
  if char_length(v_body) = 0 then
    raise exception 'MESSAGE_EMPTY' using errcode = 'P0001';
  end if;
  if char_length(v_body) > 2000 then
    raise exception 'MESSAGE_TOO_LONG' using errcode = 'P0001';
  end if;
  if (select count(*) from public.messages where sender_id = v_uid and created_at > now() - interval '10 minutes') >= 30 then
    raise exception 'MESSAGE_RATE_LIMIT' using errcode = 'P0001';
  end if;

  v_role := case when v_conv.buyer_id = v_uid then 'buyer' else 'seller' end;
  v_other := case when v_role = 'buyer' then v_conv.seller_id else v_conv.buyer_id end;

  insert into public.messages (conversation_id, sender_id, sender_role, body)
  values (p_conversation, v_uid, v_role, v_body)
  returning * into v_msg;

  update public.conversations
     set last_message_at = v_msg.created_at,
         buyer_last_read_at  = case when v_role = 'buyer'  then v_msg.created_at else buyer_last_read_at end,
         seller_last_read_at = case when v_role = 'seller' then v_msg.created_at else seller_last_read_at end
   where id = p_conversation;

  -- One "new message" notification per conversation until the other party reads it.
  if not exists (select 1 from public.notifications
                  where user_id = v_other and type = 'new_message' and read_at is null
                    and data->>'conversation_id' = p_conversation::text) then
    perform public.notify(v_other, 'new_message', v_conv.auction_id, null, v_uid,
      jsonb_build_object('conversation_id', p_conversation, 'role', case when v_role = 'buyer' then 'seller' else 'buyer' end));
  end if;
  return v_msg;
end $$;
revoke all on function public.send_message(uuid, text) from public, anon;
grant execute on function public.send_message(uuid, text) to authenticated;

-- mark_conversation_read: the caller has read it (and its "new message" notification).
create or replace function public.mark_conversation_read(p_conversation uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'P0001';
  end if;
  update public.conversations
     set buyer_last_read_at  = case when buyer_id  = v_uid then now() else buyer_last_read_at end,
         seller_last_read_at = case when seller_id = v_uid then now() else seller_last_read_at end
   where id = p_conversation and (buyer_id = v_uid or seller_id = v_uid);
  update public.notifications set read_at = now()
   where user_id = v_uid and type = 'new_message' and read_at is null
     and data->>'conversation_id' = p_conversation::text;
end $$;
revoke all on function public.mark_conversation_read(uuid) from public, anon;
grant execute on function public.mark_conversation_read(uuid) to authenticated;

-- Conversations are deleted 3 years after the sale (the privacy policy says so).
create or replace function public.purge_old_conversations()
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_n integer;
begin
  delete from public.conversations c
   using public.buyer_payments p
   where p.id = c.buyer_payment_id
     and coalesce(p.paid_at, c.created_at) < now() - interval '3 years';
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke all on function public.purge_old_conversations() from public, anon, authenticated;
grant execute on function public.purge_old_conversations() to service_role;
select cron.schedule('purge-old-conversations', '17 3 * * *', $$select public.purge_old_conversations()$$);

-- -----------------------------------------------------------------------------
-- Reports
-- -----------------------------------------------------------------------------
create table if not exists public.sale_reports (
  id               uuid primary key default gen_random_uuid(),
  buyer_payment_id uuid not null references public.buyer_payments (id) on delete cascade,
  auction_id       uuid not null references public.auctions (id) on delete cascade,
  conversation_id  uuid references public.conversations (id) on delete set null,
  reporter_id      uuid not null references public.profiles (id),
  reporter_role    text not null check (reporter_role in ('buyer', 'seller')),
  reason           text not null check (reason in (
                     'seller_wont_hand_over', 'not_as_described', 'cant_reach_seller',
                     'buyer_not_paid', 'cant_reach_buyer', 'other')),
  description      text not null check (char_length(description) between 20 and 2000),
  status           text not null default 'open' check (status in ('open', 'in_review', 'resolved')),
  outcome          text check (outcome in ('resolved', 'sale_failed')),
  resolution       text check (resolution is null or char_length(resolution) <= 2000),
  resolved_by      uuid references public.profiles (id),
  resolved_at      timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create unique index if not exists sale_reports_one_open
  on public.sale_reports (buyer_payment_id, reporter_id) where status <> 'resolved';
create index if not exists sale_reports_status_idx on public.sale_reports (status, created_at desc);

drop trigger if exists sale_reports_touch on public.sale_reports;
create trigger sale_reports_touch before update on public.sale_reports
  for each row execute function public.touch_updated_at();

alter table public.sale_reports enable row level security;
revoke all on public.sale_reports from anon, authenticated;
grant select on public.sale_reports to authenticated;
grant all on public.sale_reports to service_role;
drop policy if exists "reporters read their reports" on public.sale_reports;
create policy "reporters read their reports" on public.sale_reports
  for select to authenticated using (reporter_id = auth.uid());

-- A sale an admin marked as failed after a report.
alter table public.buyer_payments add column if not exists sale_failed_at timestamptz;

-- -----------------------------------------------------------------------------
-- Blocked from selling (admins, after a report)
-- -----------------------------------------------------------------------------
alter table public.profiles add column if not exists selling_blocked_at timestamptz;
alter table public.profiles add column if not exists selling_block_reason text;

-- New listings: a member blocked from selling can't submit a car (sellers insert
-- drafts with their own session; service-role inserts, e.g. relisting, aren't affected).
create or replace function public.auctions_require_seller()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and exists (
    select 1 from public.profiles where id = new.seller_id and selling_blocked_at is not null
  ) then
    raise exception 'SELLING_BLOCKED' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists auctions_require_seller on public.auctions;
create trigger auctions_require_seller before insert on public.auctions
  for each row execute function public.auctions_require_seller();

-- -----------------------------------------------------------------------------
-- Notifications. Widen-only, as in earlier migrations.
-- -----------------------------------------------------------------------------
do $$
declare
  v_def text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  if v_def is null or exists (
    select 1 from unnest(array['question', 'answer', 'outbid', 'listing_approved', 'listing_rejected',
      'auction_live', 'auction_ended', 'auction_won', 'listing_submitted',
      'watch_ending_soon', 'watch_live', 'inspection_rejected',
      'withdrawal_approved', 'withdrawal_declined',
      'seller_decided', 'inspection_decision_reminder', 'inspection_decision_expired',
      'history_report_rejected', 'premium_due', 'premium_paid', 'premium_failed',
      'make_suggested', 'premium_reminder', 'premium_unpaid', 'buyer_did_not_pay',
      'second_chance_offer', 'second_chance_closed', 'bidding_unblocked',
      'new_message', 'report_opened', 'report_resolved', 'account_blocked', 'selling_unblocked']) as t(v)
     where position(quote_literal(t.v) in v_def) = 0
  ) then
    alter table public.notifications drop constraint if exists notifications_type_check;
    alter table public.notifications add constraint notifications_type_check check (type in (
      'question', 'answer', 'outbid', 'listing_approved', 'listing_rejected',
      'auction_live', 'auction_ended', 'auction_won', 'listing_submitted',
      'watch_ending_soon', 'watch_live', 'inspection_rejected',
      'withdrawal_approved', 'withdrawal_declined',
      'seller_decided', 'inspection_decision_reminder', 'inspection_decision_expired',
      'history_report_rejected', 'premium_due', 'premium_paid', 'premium_failed',
      'make_suggested', 'premium_reminder', 'premium_unpaid', 'buyer_did_not_pay',
      'second_chance_offer', 'second_chance_closed', 'bidding_unblocked',
      'new_message', 'report_opened', 'report_resolved', 'account_blocked', 'selling_unblocked'
    ));
  end if;
end $$;


-- =============================================================================
-- Migration: 0027_typing_and_seen.sql
-- =============================================================================
-- =============================================================================
-- 0027: "Typing…" and "Seen" in conversations (DECISIONS.md point 14).
--
-- - Seen: conversations.buyer_last_read_at / seller_last_read_at already record when
--   each party last read the conversation. Adding conversations to Realtime lets the
--   other party's page update "Sent" to "Seen" live (Realtime applies the existing
--   select policy, so only the two parties receive the changes).
-- - Typing: short "typing" signals between the two parties go over a private
--   Realtime broadcast channel "conversation:<id>" and are never stored. These
--   policies let only the buyer and the seller of that conversation join and send.
--
-- Idempotent: safe to run more than once. Nothing is dropped.
-- =============================================================================

do $$
begin
  if not exists (select 1 from pg_publication_tables
                  where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'conversations') then
    alter publication supabase_realtime add table public.conversations;
  end if;
end $$;

-- Is the signed-in user a party to the conversation in this Realtime topic?
create or replace function public.is_conversation_party(p_topic text)
returns boolean language sql stable security definer set search_path = public as $$
  select p_topic like 'conversation:%'
     and exists (
       select 1 from public.conversations c
        where c.id::text = substring(p_topic from 14)
          and (c.buyer_id = auth.uid() or c.seller_id = auth.uid())
     );
$$;
revoke all on function public.is_conversation_party(text) from public, anon;
grant execute on function public.is_conversation_party(text) to authenticated;

-- realtime.messages already has row level security (Supabase owns the table); these
-- policies only allow the two parties on a "conversation:<id>" topic.
do $$
begin
  if to_regclass('realtime.messages') is not null then
    drop policy if exists "conversation parties receive typing" on realtime.messages;
    create policy "conversation parties receive typing" on realtime.messages
      for select to authenticated
      using (realtime.messages.extension = 'broadcast' and public.is_conversation_party(realtime.topic()));
    drop policy if exists "conversation parties send typing" on realtime.messages;
    create policy "conversation parties send typing" on realtime.messages
      for insert to authenticated
      with check (realtime.messages.extension = 'broadcast' and public.is_conversation_party(realtime.topic()));
  end if;
end $$;


-- =============================================================================
-- Migration: 0028_email_outbox.sql
-- =============================================================================
-- =============================================================================
-- 0028: Emails to the winner and the seller (DECISIONS.md point 15).
--
-- Emails follow notifications: a notification of an emailed type (a sale, payment
-- needed, the reminder, premium paid, buyer didn't pay, a second-chance offer) is
-- also sent by email by the app (/api/email/send), at most once. The app sends only
-- when SMTP is configured (SMTP_HOST and friends in Vercel); until then nothing is
-- sent and these columns stay empty.
--
-- - notifications.emailed_at / email_attempts / email_error: what happened.
-- - A trigger asks the app to send right away; pg_cron retries every 5 minutes.
--
-- Idempotent: safe to run more than once. Nothing is dropped.
-- =============================================================================

alter table public.notifications add column if not exists emailed_at timestamptz;
alter table public.notifications add column if not exists email_attempts integer not null default 0;
alter table public.notifications add column if not exists email_error text;

create index if not exists notifications_email_pending_idx
  on public.notifications (created_at)
  where emailed_at is null;

-- The types that are emailed (lib/email/templates.ts has the texts).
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
    else false
  end;
$$;

-- Send right away (the app does nothing when SMTP isn't configured).
create or replace function public.notifications_email_now()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if public.notification_is_emailed(new.type, new.data) then
    perform public.call_app_job('/api/email/send');
  end if;
  return null;
end $$;

drop trigger if exists notifications_email_now on public.notifications;
create trigger notifications_email_now
  after insert on public.notifications
  for each row execute function public.notifications_email_now();

-- Retries (a job with this name is replaced, not duplicated).
select cron.schedule('send-emails', '*/5 * * * *', $$select public.call_app_job('/api/email/send')$$);


-- =============================================================================
-- Migration: 0029_contact_seller.sql
-- =============================================================================
-- =============================================================================
-- 0029: "Contact seller" before bidding, and viewing requests (DECISIONS.md point 14).
--
-- One conversation per buyer and car, in the existing conversations / messages tables:
-- - A signed-in member with a complete profile and accepted bidding terms (not blocked,
--   not the seller) can open one while the auction is upcoming or live, with a topic:
--   'viewing', 'inspection' or 'question'. After-sale conversations have topic 'sale'.
-- - If that buyer wins and pays the buyer's premium, the same conversation carries on
--   as the after-sale conversation (conversation_on_paid attaches the payment). A winner
--   without one gets a new conversation, as before.
-- - Contact details (phone numbers, email addresses, links) in messages are replaced by
--   "[contact details hidden]" until the premium is paid; the original text is kept in
--   messages_private, which only admins (service role) read. Messages sent after the
--   premium is paid aren't masked; earlier ones stay masked.
-- - Conversations of buyers who didn't win become read-only when the auction ends.
-- - viewing_requests: the buyer or seller proposes 1-3 times; the other confirms one or
--   declines. shared_phones: after a confirmed viewing, a party can share their own phone.
-- - conversation_reports: either party reports a conversation; admins review them on
--   /admin/messages and can close it or block a member from messaging.
-- - Every write goes through the security definer functions below, which check the
--   caller, the conversation's state and the rate limits (20 messages an hour, 10 new
--   conversations a day before a sale).
--
-- Idempotent: safe to run more than once. Nothing is dropped; existing conversations
-- and messages aren't rewritten (they get topic 'sale'). place_bid is not touched.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Conversations: topic, status, one per buyer and car, no sale needed
-- -----------------------------------------------------------------------------
alter table public.conversations add column if not exists topic text;
alter table public.conversations add column if not exists status text not null default 'open';
alter table public.conversations add column if not exists sale_confirmed_at timestamptz;
alter table public.conversations add column if not exists closed_at timestamptz;
alter table public.conversations alter column buyer_payment_id drop not null;

-- Existing conversations are after-sale ones.
update public.conversations set topic = 'sale' where topic is null;
update public.conversations set sale_confirmed_at = created_at where sale_confirmed_at is null and buyer_payment_id is not null;
alter table public.conversations alter column topic set default 'sale';
alter table public.conversations alter column topic set not null;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.conversations'::regclass and conname = 'conversations_topic_check') then
    alter table public.conversations add constraint conversations_topic_check
      check (topic in ('viewing', 'inspection', 'question', 'sale'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.conversations'::regclass and conname = 'conversations_status_check') then
    alter table public.conversations add constraint conversations_status_check check (status in ('open', 'closed'));
  end if;
  -- One conversation per buyer and car. Stop with a clear message rather than guess
  -- if older data ever had two (a sale is paid once per auction, so it shouldn't).
  if not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'conversations_auction_buyer_key') then
    if exists (select 1 from public.conversations group by auction_id, buyer_id having count(*) > 1) then
      raise exception 'Two conversations exist for the same buyer and car. Merge them by hand before running 0029.';
    end if;
    create unique index conversations_auction_buyer_key on public.conversations (auction_id, buyer_id);
  end if;
end $$;
create index if not exists conversations_buyer_created_idx on public.conversations (buyer_id, created_at desc);

-- -----------------------------------------------------------------------------
-- Messages: masked contact details, originals for admins only
-- -----------------------------------------------------------------------------
alter table public.messages add column if not exists masked boolean not null default false;

create table if not exists public.messages_private (
  -- Deferred: the original is stored by the BEFORE INSERT trigger, before the message row exists.
  message_id    uuid primary key references public.messages (id) on delete cascade deferrable initially deferred,
  original_body text not null,
  created_at    timestamptz not null default now()
);
alter table public.messages_private enable row level security;
revoke all on public.messages_private from anon, authenticated;
grant all on public.messages_private to service_role;

-- Replaces phone numbers, email addresses and links with "[contact details hidden]".
-- Phone numbers: 7-15 digits with spaces, dots, dashes, slashes or brackets between them,
-- but not prices (after €/EUR), measurements (before km, hp, kW...) or dates.
create or replace function public.mask_contact_details(p_text text)
returns text language plpgsql immutable set search_path = public as $$
declare
  v text := p_text;
  m text[];
  v_digits integer;
  c_token constant text := '[contact details hidden]';
begin
  if v is null then
    return v;
  end if;
  v := regexp_replace(v, '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', c_token, 'g');
  v := regexp_replace(v, '(https?://|www\.)[^\s]+', c_token, 'gi');
  v := regexp_replace(v,
    '\m[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)*\.(com|net|org|info|biz|io|eu|ee|lv|lt|fi|se|no|dk|de|at|ch|nl|be|fr|it|es|pt|pl|cz|sk|hu|ro|bg|gr|ie|uk|co|me|app|link|ly|to|ru|ua|lu|si|hr|cy|mt|is)\M(/[^\s]*)?',
    c_token, 'gi');
  for m in
    select regexp_matches(v, '(€ ?|eur ?)?(\+?\(?\d[\d .()/-]{5,}\d\)?)( ?(km|€|eur|kw|hp|ps|cc|kg|mm|nm|l/100))?', 'gi')
  loop
    continue when m[1] is not null or m[3] is not null;
    continue when m[2] ~ '\d{4}-\d{1,2}-\d{1,2}' or m[2] ~ '(^|[^\d])\d{1,2}[./]\d{1,2}[./]\d{2,4}';
    v_digits := char_length(regexp_replace(m[2], '\D', '', 'g'));
    continue when v_digits < 7 or v_digits > 15;
    v := replace(v, m[2], c_token);
  end loop;
  return v;
end $$;
revoke all on function public.mask_contact_details(text) from public, anon;
grant execute on function public.mask_contact_details(text) to authenticated, service_role;

-- Masked unless the conversation's buyer's premium is paid (Biddr support is never masked).
create or replace function public.messages_mask_contacts()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_masked text;
begin
  if new.sender_role = 'support' then
    return new;
  end if;
  if exists (
    select 1 from public.conversations c join public.buyer_payments p on p.id = c.buyer_payment_id
     where c.id = new.conversation_id and p.status = 'paid'
  ) then
    return new;
  end if;
  v_masked := public.mask_contact_details(new.body);
  if v_masked is distinct from new.body then
    insert into public.messages_private (message_id, original_body) values (new.id, new.body)
    on conflict (message_id) do nothing;
    new.body := v_masked;
    new.masked := true;
  end if;
  return new;
end $$;
drop trigger if exists messages_mask_contacts on public.messages;
create trigger messages_mask_contacts before insert on public.messages
  for each row execute function public.messages_mask_contacts();

-- -----------------------------------------------------------------------------
-- Blocked from messaging (admins, after a report)
-- -----------------------------------------------------------------------------
alter table public.profiles add column if not exists messaging_blocked_at timestamptz;
alter table public.profiles add column if not exists messaging_block_reason text;

-- -----------------------------------------------------------------------------
-- Viewing requests, shared phones, reports
-- -----------------------------------------------------------------------------
create table if not exists public.viewing_requests (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  proposed_slots  timestamptz[] not null check (cardinality(proposed_slots) between 1 and 3),
  confirmed_slot  timestamptz,
  status          text not null default 'proposed' check (status in ('proposed', 'confirmed', 'declined', 'cancelled')),
  created_by      uuid not null references public.profiles (id),
  responded_by    uuid references public.profiles (id),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists viewing_requests_conversation_idx on public.viewing_requests (conversation_id, created_at);
create index if not exists viewing_requests_creator_idx on public.viewing_requests (created_by, created_at desc);
alter table public.viewing_requests enable row level security;
revoke all on public.viewing_requests from anon, authenticated;
grant select on public.viewing_requests to authenticated;
grant all on public.viewing_requests to service_role;
drop policy if exists "parties read viewing requests" on public.viewing_requests;
create policy "parties read viewing requests" on public.viewing_requests
  for select to authenticated using (
    exists (select 1 from public.conversations c
             where c.id = conversation_id and (c.buyer_id = auth.uid() or c.seller_id = auth.uid()))
  );

create table if not exists public.shared_phones (
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  user_id         uuid not null references public.profiles (id) on delete cascade,
  shared_at       timestamptz not null default now(),
  primary key (conversation_id, user_id)
);
alter table public.shared_phones enable row level security;
revoke all on public.shared_phones from anon, authenticated;
grant select on public.shared_phones to authenticated;
grant all on public.shared_phones to service_role;
drop policy if exists "parties read shared phones" on public.shared_phones;
create policy "parties read shared phones" on public.shared_phones
  for select to authenticated using (
    exists (select 1 from public.conversations c
             where c.id = conversation_id and (c.buyer_id = auth.uid() or c.seller_id = auth.uid()))
  );

create table if not exists public.conversation_reports (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  reporter_id     uuid not null references public.profiles (id),
  reason          text not null check (char_length(reason) between 10 and 1000),
  resolved_at     timestamptz,
  resolved_by     uuid references public.profiles (id),
  created_at      timestamptz not null default now()
);
create unique index if not exists conversation_reports_one_open
  on public.conversation_reports (conversation_id, reporter_id) where resolved_at is null;
create index if not exists conversation_reports_open_idx on public.conversation_reports (created_at desc) where resolved_at is null;
alter table public.conversation_reports enable row level security;
revoke all on public.conversation_reports from anon, authenticated;
grant select on public.conversation_reports to authenticated;
grant all on public.conversation_reports to service_role;
drop policy if exists "reporters read their conversation reports" on public.conversation_reports;
create policy "reporters read their conversation reports" on public.conversation_reports
  for select to authenticated using (reporter_id = auth.uid());

-- Live updates in the conversation (Realtime applies the select policies).
do $$
declare
  t text;
begin
  foreach t in array array['viewing_requests', 'shared_phones'] loop
    if not exists (select 1 from pg_publication_tables
                    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- The conversation's state: which phase it is in and whether it takes new messages.
--   phase 'sale': the buyer's premium is paid (or was: refunded and cancelled close it).
--   phase 'pre_sale': before that. Writable while the auction is upcoming or live, and
--   for the winner (or a second-chance buyer) while their premium is being paid.
-- -----------------------------------------------------------------------------
create or replace function public.conversation_state(p_conversation uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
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
revoke all on function public.conversation_state(uuid) from public, anon;
grant execute on function public.conversation_state(uuid) to authenticated, service_role;

-- Can this member contact sellers? (the same checks as bidding, plus messaging blocks)
create or replace function public.contact_requirement(p_user uuid)
returns text language sql stable security definer set search_path = public as $$
  select case
    when not public.bidder_profile_complete(p_user) then 'PROFILE_INCOMPLETE'
    when not public.bidder_terms_accepted(p_user) then 'TERMS_NOT_ACCEPTED'
    when public.bidder_blocked(p_user) then 'BIDDING_BLOCKED'
    when exists (select 1 from public.profiles where id = p_user and messaging_blocked_at is not null) then 'MESSAGING_BLOCKED'
  end;
$$;
revoke all on function public.contact_requirement(uuid) from public, anon, authenticated;
grant execute on function public.contact_requirement(uuid) to service_role;

-- Shared by the functions below: the caller's conversation, or an error.
create or replace function public.conversation_for_party(p_conversation uuid, p_uid uuid)
returns public.conversations language plpgsql stable security definer set search_path = public as $$
declare
  v_conv public.conversations;
begin
  if p_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'P0001';
  end if;
  select * into v_conv from public.conversations where id = p_conversation;
  if not found or (v_conv.buyer_id <> p_uid and v_conv.seller_id <> p_uid) then
    raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0001';
  end if;
  return v_conv;
end $$;
revoke all on function public.conversation_for_party(uuid, uuid) from public, anon, authenticated;

create or replace function public.require_writable(p_conversation uuid, p_uid uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_state jsonb := public.conversation_state(p_conversation);
begin
  if exists (select 1 from public.profiles where id = p_uid and messaging_blocked_at is not null) then
    raise exception 'MESSAGING_BLOCKED' using errcode = 'P0001';
  end if;
  if not coalesce((v_state->>'writable')::boolean, false) then
    raise exception '%', coalesce(v_state->>'reason', 'CONVERSATION_CLOSED') using errcode = 'P0001';
  end if;
  return v_state;
end $$;
revoke all on function public.require_writable(uuid, uuid) from public, anon, authenticated;

-- A thread was active: newest first in the inbox, and the actor has read it.
create or replace function public.touch_conversation(p_conversation uuid, p_uid uuid, p_at timestamptz)
returns void language sql security definer set search_path = public as $$
  update public.conversations
     set last_message_at = p_at,
         buyer_last_read_at  = case when buyer_id  = p_uid then p_at else buyer_last_read_at end,
         seller_last_read_at = case when seller_id = p_uid then p_at else seller_last_read_at end
   where id = p_conversation;
$$;
revoke all on function public.touch_conversation(uuid, uuid, timestamptz) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- send_message: the only way a member writes a message (now for both phases).
-- -----------------------------------------------------------------------------
create or replace function public.send_message(p_conversation uuid, p_body text)
returns public.messages
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_conv public.conversations;
  v_state jsonb;
  v_role text;
  v_body text := btrim(coalesce(p_body, ''));
  v_msg public.messages;
  v_other uuid;
begin
  v_conv := public.conversation_for_party(p_conversation, v_uid);
  v_state := public.require_writable(p_conversation, v_uid);
  if char_length(v_body) = 0 then
    raise exception 'MESSAGE_EMPTY' using errcode = 'P0001';
  end if;
  if char_length(v_body) > 2000 then
    raise exception 'MESSAGE_TOO_LONG' using errcode = 'P0001';
  end if;
  if v_state->>'phase' = 'sale' then
    if (select count(*) from public.messages where sender_id = v_uid and created_at > now() - interval '10 minutes') >= 30 then
      raise exception 'MESSAGE_RATE_LIMIT' using errcode = 'P0001';
    end if;
  elsif (select count(*) from public.messages where sender_id = v_uid and created_at > now() - interval '1 hour') >= 20 then
    raise exception 'MESSAGE_RATE_LIMIT' using errcode = 'P0001';
  end if;

  v_role := case when v_conv.buyer_id = v_uid then 'buyer' else 'seller' end;
  v_other := case when v_role = 'buyer' then v_conv.seller_id else v_conv.buyer_id end;

  insert into public.messages (conversation_id, sender_id, sender_role, body)
  values (p_conversation, v_uid, v_role, v_body)
  returning * into v_msg;
  perform public.touch_conversation(p_conversation, v_uid, v_msg.created_at);

  -- One "new message" notification per conversation until the other party reads it.
  if not exists (select 1 from public.notifications
                  where user_id = v_other and type = 'new_message' and read_at is null
                    and data->>'conversation_id' = p_conversation::text) then
    perform public.notify(v_other, 'new_message', v_conv.auction_id, null, v_uid,
      jsonb_build_object('conversation_id', p_conversation, 'role', case when v_role = 'buyer' then 'seller' else 'buyer' end));
  end if;
  return v_msg;
end $$;
revoke all on function public.send_message(uuid, text) from public, anon;
grant execute on function public.send_message(uuid, text) to authenticated;

-- -----------------------------------------------------------------------------
-- start_conversation: "Contact seller". Returns the conversation (an existing one for
-- this buyer and car is reused, with the message added to it).
-- -----------------------------------------------------------------------------
create or replace function public.start_conversation(p_auction uuid, p_topic text, p_body text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_auction public.auctions;
  v_requirement text;
  v_id uuid;
  v_body text := btrim(coalesce(p_body, ''));
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'P0001';
  end if;
  select * into v_auction from public.auctions where id = p_auction;
  if not found or v_auction.status not in ('upcoming', 'live') or v_auction.ends_at <= now() then
    raise exception 'AUCTION_NOT_OPEN' using errcode = 'P0001';
  end if;
  if v_auction.is_demo then
    raise exception 'DEMO_AUCTION' using errcode = 'P0001';
  end if;
  if v_auction.seller_id = v_uid then
    raise exception 'OWN_AUCTION' using errcode = 'P0001';
  end if;
  v_requirement := public.contact_requirement(v_uid);
  if v_requirement is not null then
    raise exception '%', v_requirement using errcode = 'P0001';
  end if;
  if p_topic is null or p_topic not in ('viewing', 'inspection', 'question') then
    raise exception 'TOPIC_REQUIRED' using errcode = 'P0001';
  end if;
  if char_length(v_body) = 0 then
    raise exception 'MESSAGE_EMPTY' using errcode = 'P0001';
  end if;
  if char_length(v_body) > 2000 then
    raise exception 'MESSAGE_TOO_LONG' using errcode = 'P0001';
  end if;

  select id into v_id from public.conversations where auction_id = p_auction and buyer_id = v_uid;
  if v_id is null then
    if (select count(*) from public.conversations
         where buyer_id = v_uid and topic <> 'sale' and created_at > now() - interval '1 day') >= 10 then
      raise exception 'CONVERSATION_RATE_LIMIT' using errcode = 'P0001';
    end if;
    insert into public.conversations (auction_id, buyer_id, seller_id, topic)
    values (p_auction, v_uid, v_auction.seller_id, p_topic)
    on conflict (auction_id, buyer_id) do nothing
    returning id into v_id;
    if v_id is null then
      select id into v_id from public.conversations where auction_id = p_auction and buyer_id = v_uid;
    end if;
  end if;
  perform public.send_message(v_id, v_body);
  return v_id;
end $$;
revoke all on function public.start_conversation(uuid, text, text) from public, anon;
grant execute on function public.start_conversation(uuid, text, text) to authenticated;

-- -----------------------------------------------------------------------------
-- Viewing requests
-- -----------------------------------------------------------------------------
create or replace function public.propose_viewing(p_conversation uuid, p_slots timestamptz[])
returns public.viewing_requests language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_conv public.conversations;
  v_slots timestamptz[];
  v_row public.viewing_requests;
begin
  v_conv := public.conversation_for_party(p_conversation, v_uid);
  perform public.require_writable(p_conversation, v_uid);
  select array_agg(distinct s order by s) into v_slots from unnest(coalesce(p_slots, '{}')) s where s is not null;
  if v_slots is null or cardinality(v_slots) < 1 or cardinality(v_slots) > 3 then
    raise exception 'VIEWING_SLOTS' using errcode = 'P0001';
  end if;
  if exists (select 1 from unnest(v_slots) s where s <= now() or s > now() + interval '90 days') then
    raise exception 'VIEWING_SLOT_TIME' using errcode = 'P0001';
  end if;
  if (select count(*) from public.viewing_requests where created_by = v_uid and created_at > now() - interval '1 day') >= 10 then
    raise exception 'VIEWING_RATE_LIMIT' using errcode = 'P0001';
  end if;
  -- New times replace any still waiting for an answer.
  update public.viewing_requests set status = 'cancelled', updated_at = now()
   where conversation_id = p_conversation and status = 'proposed';
  insert into public.viewing_requests (conversation_id, proposed_slots, created_by)
  values (p_conversation, v_slots, v_uid)
  returning * into v_row;
  perform public.touch_conversation(p_conversation, v_uid, v_row.created_at);
  perform public.notify(case when v_conv.buyer_id = v_uid then v_conv.seller_id else v_conv.buyer_id end,
    'viewing_update', v_conv.auction_id, null, v_uid,
    jsonb_build_object('conversation_id', p_conversation, 'request_id', v_row.id, 'status', 'proposed'));
  return v_row;
end $$;
revoke all on function public.propose_viewing(uuid, timestamptz[]) from public, anon;
grant execute on function public.propose_viewing(uuid, timestamptz[]) to authenticated;

-- p_action: 'confirm' (with one of the proposed times) or 'decline', by the other
-- party; 'cancel' by the proposer while waiting, or by either party once confirmed.
create or replace function public.respond_viewing(p_request uuid, p_action text, p_slot timestamptz default null)
returns public.viewing_requests language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_req public.viewing_requests;
  v_conv public.conversations;
  v_other uuid;
begin
  select * into v_req from public.viewing_requests where id = p_request;
  if not found then
    raise exception 'VIEWING_NOT_FOUND' using errcode = 'P0001';
  end if;
  v_conv := public.conversation_for_party(v_req.conversation_id, v_uid);
  perform public.require_writable(v_req.conversation_id, v_uid);
  v_other := case when v_conv.buyer_id = v_uid then v_conv.seller_id else v_conv.buyer_id end;

  if p_action = 'confirm' then
    if v_req.status <> 'proposed' or v_req.created_by = v_uid then
      raise exception 'VIEWING_NOT_PENDING' using errcode = 'P0001';
    end if;
    if p_slot is null or not (p_slot = any (v_req.proposed_slots)) or p_slot <= now() then
      raise exception 'VIEWING_SLOT_TIME' using errcode = 'P0001';
    end if;
    update public.viewing_requests
       set status = 'confirmed', confirmed_slot = p_slot, responded_by = v_uid, updated_at = now()
     where id = p_request returning * into v_req;
  elsif p_action = 'decline' then
    if v_req.status <> 'proposed' or v_req.created_by = v_uid then
      raise exception 'VIEWING_NOT_PENDING' using errcode = 'P0001';
    end if;
    update public.viewing_requests set status = 'declined', responded_by = v_uid, updated_at = now()
     where id = p_request returning * into v_req;
  elsif p_action = 'cancel' then
    if not (v_req.status = 'confirmed' or (v_req.status = 'proposed' and v_req.created_by = v_uid)) then
      raise exception 'VIEWING_NOT_PENDING' using errcode = 'P0001';
    end if;
    update public.viewing_requests set status = 'cancelled', responded_by = v_uid, updated_at = now()
     where id = p_request returning * into v_req;
  else
    raise exception 'VIEWING_ACTION' using errcode = 'P0001';
  end if;

  perform public.touch_conversation(v_req.conversation_id, v_uid, v_req.updated_at);
  perform public.notify(v_other, 'viewing_update', v_conv.auction_id, null, v_uid,
    jsonb_build_object('conversation_id', v_conv.id, 'request_id', v_req.id, 'status', v_req.status, 'slot', v_req.confirmed_slot));
  -- A confirmed viewing: both get a notification (the confirmer too, as a record).
  if v_req.status = 'confirmed' then
    perform public.notify(v_uid, 'viewing_update', v_conv.auction_id, null, null,
      jsonb_build_object('conversation_id', v_conv.id, 'request_id', v_req.id, 'status', 'confirmed', 'slot', v_req.confirmed_slot));
  end if;
  return v_req;
end $$;
revoke all on function public.respond_viewing(uuid, text, timestamptz) from public, anon;
grant execute on function public.respond_viewing(uuid, text, timestamptz) to authenticated;

-- -----------------------------------------------------------------------------
-- Phone numbers, deliberately shared for a confirmed viewing (can't be taken back).
-- -----------------------------------------------------------------------------
create or replace function public.share_phone(p_conversation uuid)
returns public.shared_phones language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_conv public.conversations;
  v_row public.shared_phones;
begin
  v_conv := public.conversation_for_party(p_conversation, v_uid);
  perform public.require_writable(p_conversation, v_uid);
  if not exists (select 1 from public.viewing_requests where conversation_id = p_conversation and status = 'confirmed') then
    raise exception 'VIEWING_NOT_CONFIRMED' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.profiles where id = v_uid and nullif(btrim(phone), '') is not null) then
    raise exception 'PHONE_MISSING' using errcode = 'P0001';
  end if;
  insert into public.shared_phones (conversation_id, user_id) values (p_conversation, v_uid)
  on conflict (conversation_id, user_id) do nothing;
  select * into v_row from public.shared_phones where conversation_id = p_conversation and user_id = v_uid;
  perform public.notify(case when v_conv.buyer_id = v_uid then v_conv.seller_id else v_conv.buyer_id end,
    'viewing_update', v_conv.auction_id, null, v_uid,
    jsonb_build_object('conversation_id', p_conversation, 'status', 'phone_shared'));
  return v_row;
end $$;
revoke all on function public.share_phone(uuid) from public, anon;
grant execute on function public.share_phone(uuid) to authenticated;

-- The phone numbers shared in this conversation (for its two parties only).
create or replace function public.conversation_shared_phones(p_conversation uuid)
returns table (user_id uuid, phone text, shared_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.conversation_for_party(p_conversation, auth.uid());
  return query
    select s.user_id, p.phone, s.shared_at
      from public.shared_phones s join public.profiles p on p.id = s.user_id
     where s.conversation_id = p_conversation
     order by s.shared_at;
end $$;
revoke all on function public.conversation_shared_phones(uuid) from public, anon;
grant execute on function public.conversation_shared_phones(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- Reports
-- -----------------------------------------------------------------------------
create or replace function public.report_conversation(p_conversation uuid, p_reason text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_conv public.conversations;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_id uuid;
  v_admin uuid;
begin
  v_conv := public.conversation_for_party(p_conversation, v_uid);
  if char_length(v_reason) < 10 then
    raise exception 'REPORT_REASON_SHORT' using errcode = 'P0001';
  end if;
  if char_length(v_reason) > 1000 then
    raise exception 'REPORT_REASON_LONG' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.conversation_reports
              where conversation_id = p_conversation and reporter_id = v_uid and resolved_at is null) then
    raise exception 'REPORT_ALREADY_OPEN' using errcode = 'P0001';
  end if;
  if (select count(*) from public.conversation_reports where reporter_id = v_uid and created_at > now() - interval '1 day') >= 5 then
    raise exception 'REPORT_RATE_LIMIT' using errcode = 'P0001';
  end if;
  insert into public.conversation_reports (conversation_id, reporter_id, reason)
  values (p_conversation, v_uid, v_reason)
  returning id into v_id;
  for v_admin in select id from public.profiles where role = 'admin' loop
    perform public.notify(v_admin, 'conversation_reported', v_conv.auction_id, null, v_uid,
      jsonb_build_object('conversation_id', p_conversation, 'report_id', v_id));
  end loop;
  return v_id;
end $$;
revoke all on function public.report_conversation(uuid, text) from public, anon;
grant execute on function public.report_conversation(uuid, text) to authenticated;

-- Reading the conversation also reads its viewing notifications.
create or replace function public.mark_conversation_read(p_conversation uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'P0001';
  end if;
  update public.conversations
     set buyer_last_read_at  = case when buyer_id  = v_uid then now() else buyer_last_read_at end,
         seller_last_read_at = case when seller_id = v_uid then now() else seller_last_read_at end
   where id = p_conversation and (buyer_id = v_uid or seller_id = v_uid);
  update public.notifications set read_at = now()
   where user_id = v_uid and type in ('new_message', 'viewing_update') and read_at is null
     and data->>'conversation_id' = p_conversation::text;
end $$;
revoke all on function public.mark_conversation_read(uuid) from public, anon;
grant execute on function public.mark_conversation_read(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- After the sale: the buyer's conversation (if any) becomes the after-sale one.
-- -----------------------------------------------------------------------------
create or replace function public.conversation_on_paid()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'paid' then
    insert into public.conversations (auction_id, buyer_payment_id, buyer_id, seller_id, topic, sale_confirmed_at)
    values (new.auction_id, new.id, new.winner_id, new.seller_id, 'sale', now())
    on conflict (auction_id, buyer_id) do update
      set buyer_payment_id  = coalesce(public.conversations.buyer_payment_id, excluded.buyer_payment_id),
          sale_confirmed_at = coalesce(public.conversations.sale_confirmed_at, now());
  end if;
  return null;
end $$;
-- (The trigger on buyer_payments from 0026 already calls this function.)

-- Conversations are deleted 3 years after the sale; ones without a sale 3 years after
-- the auction ended.
create or replace function public.purge_old_conversations()
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_n integer;
  v_m integer;
begin
  delete from public.conversations c
   using public.buyer_payments p
   where p.id = c.buyer_payment_id
     and coalesce(p.paid_at, c.created_at) < now() - interval '3 years';
  get diagnostics v_n = row_count;
  delete from public.conversations c
   using public.auctions a
   where c.buyer_payment_id is null and a.id = c.auction_id
     and a.ends_at < now() - interval '3 years';
  get diagnostics v_m = row_count;
  return v_n + v_m;
end $$;
revoke all on function public.purge_old_conversations() from public, anon, authenticated;
grant execute on function public.purge_old_conversations() to service_role;

-- -----------------------------------------------------------------------------
-- Notifications. Widen-only, as in earlier migrations.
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
      'viewing_update', 'conversation_reported', 'messaging_unblocked'];
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  if v_def is null or exists (select 1 from unnest(v_types) as t(v) where position(quote_literal(t.v) in v_def) = 0) then
    alter table public.notifications drop constraint if exists notifications_type_check;
    -- Same "type in (...)" form as before, so earlier migrations re-run safely.
    execute format('alter table public.notifications add constraint notifications_type_check check (type in (%s))',
      (select string_agg(quote_literal(t), ', ') from unnest(v_types) t));
  end if;
end $$;


-- =============================================================================
-- Migration: 0030_listing_checks.sql
-- =============================================================================
-- =============================================================================
-- 0030: Automated fake-listing checks and seller identity (DECISIONS.md point 16).
--
-- - profiles: Stripe Identity status for sellers (one verification per member, reused
--   for later listings). Only the status, the verified name, the document's country,
--   when it was verified and the Stripe session id are kept; never document images or
--   numbers. is_verified_seller is public (the "Verified seller" text on the seller
--   card); everything else is hidden by the column grants.
-- - listing_verifications (one per listing, admin-only): the registration certificate
--   and owner authorisation files, the live challenge (a 6-character code valid for 15
--   minutes, and the two camera photos), the values read from them, the outcome
--   (green / yellow / red), hold and retry state, the admin's content approval and
--   override, and when the files were deleted.
-- - listing_checks (admin-only): one row per check per run: status pass / warn / fail,
--   the extracted values, confidence, reason.
-- - listing_check_costs (admin-only): an estimate per API call (model, tokens, images).
-- - Files are deleted 30 days after the auction ends (daily job, /api/listing-checks/purge).
--
-- Every write goes through the server (service role); members have no access to these
-- tables. Idempotent: safe to run more than once. Nothing is dropped.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Seller identity (Stripe Identity)
-- -----------------------------------------------------------------------------
alter table public.profiles add column if not exists identity_status text not null default 'none';
alter table public.profiles add column if not exists identity_verified_name text;
alter table public.profiles add column if not exists identity_document_country text;
alter table public.profiles add column if not exists identity_verified_at timestamptz;
alter table public.profiles add column if not exists identity_session_id text;
alter table public.profiles add column if not exists is_verified_seller boolean
  generated always as (identity_status = 'verified') stored;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.profiles'::regclass and conname = 'profiles_identity_status_check') then
    alter table public.profiles add constraint profiles_identity_status_check
      check (identity_status in ('none', 'pending', 'requires_input', 'verified', 'canceled'));
  end if;
end $$;

-- Public: only whether the seller is verified (the other identity columns stay hidden).
grant select (is_verified_seller) on public.profiles to anon, authenticated;

-- -----------------------------------------------------------------------------
-- One verification record per listing
-- -----------------------------------------------------------------------------
create table if not exists public.listing_verifications (
  auction_id            uuid primary key references public.auctions (id) on delete cascade,
  seller_id             uuid not null references public.profiles (id),
  -- Documents in the private inspection-uploads bucket (<seller id>/<auction id>/...).
  registration_paths    text[] not null default '{}',
  seller_is_owner       boolean not null default true,
  authorisation_paths   text[] not null default '{}',
  documents_uploaded_at timestamptz,
  -- The live challenge.
  challenge_code        text,
  challenge_issued_at   timestamptz,
  challenge_expires_at  timestamptz,
  challenge_issue_log   timestamptz[] not null default '{}',
  vin_photo_path        text,
  odometer_photo_path   text,
  photos_taken_at       timestamptz,
  -- What the automated checks found (extracted values only, never raw API responses).
  extracted             jsonb,
  outcome               text not null default 'pending',
  outcome_reasons       text[] not null default '{}',
  waiting_for_identity  boolean not null default false,
  checked_at            timestamptz,
  run_count             integer not null default 0,
  red_count             integer not null default 0,
  on_hold               boolean not null default false,
  needs_admin           boolean not null default false,
  -- The admin's decisions.
  content_approved_at   timestamptz,
  content_approved_by   uuid references public.profiles (id),
  override_at           timestamptz,
  override_by           uuid references public.profiles (id),
  override_reason       text,
  override_outcome      text,
  -- Retention.
  files_purged_at       timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.listing_verifications'::regclass and conname = 'listing_verifications_outcome_check') then
    alter table public.listing_verifications add constraint listing_verifications_outcome_check
      check (outcome in ('pending', 'green', 'yellow', 'red'));
  end if;
end $$;
create index if not exists listing_verifications_queue_idx on public.listing_verifications (needs_admin, outcome);
create index if not exists listing_verifications_seller_idx on public.listing_verifications (seller_id);

drop trigger if exists listing_verifications_touch on public.listing_verifications;
create trigger listing_verifications_touch before update on public.listing_verifications
  for each row execute function public.touch_updated_at();

alter table public.listing_verifications enable row level security;
revoke all on public.listing_verifications from anon, authenticated;
grant all on public.listing_verifications to service_role;

-- -----------------------------------------------------------------------------
-- Check results and cost estimates (admin-only)
-- -----------------------------------------------------------------------------
create table if not exists public.listing_checks (
  id          uuid primary key default gen_random_uuid(),
  auction_id  uuid not null references public.auctions (id) on delete cascade,
  run_id      uuid not null,
  check_name  text not null check (check_name in ('code', 'vin', 'mileage', 'owner', 'appearance', 'images')),
  status      text not null check (status in ('pass', 'warn', 'fail')),
  hard        boolean not null default false,
  extracted   jsonb not null default '{}'::jsonb,
  confidence  text check (confidence is null or confidence in ('high', 'medium', 'low')),
  reason      text,
  checked_at  timestamptz not null default now()
);
create index if not exists listing_checks_auction_idx on public.listing_checks (auction_id, checked_at desc);
alter table public.listing_checks enable row level security;
revoke all on public.listing_checks from anon, authenticated;
grant all on public.listing_checks to service_role;

create table if not exists public.listing_check_costs (
  id            uuid primary key default gen_random_uuid(),
  auction_id    uuid references public.auctions (id) on delete set null,
  provider      text not null check (provider in ('anthropic', 'google_vision')),
  model         text,
  purpose       text not null,
  input_tokens  integer not null default 0,
  output_tokens integer not null default 0,
  units         integer not null default 0,
  cost_usd      numeric(10, 5) not null default 0,
  created_at    timestamptz not null default now()
);
create index if not exists listing_check_costs_created_idx on public.listing_check_costs (created_at desc);
create index if not exists listing_check_costs_auction_idx on public.listing_check_costs (auction_id);
alter table public.listing_check_costs enable row level security;
revoke all on public.listing_check_costs from anon, authenticated;
grant all on public.listing_check_costs to service_role;

-- -----------------------------------------------------------------------------
-- Notifications. Widen-only, as in earlier migrations.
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
      'identity_required', 'identity_verified', 'listing_on_hold', 'listing_needs_check'];
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  if v_def is null or exists (select 1 from unnest(v_types) as t(v) where position(quote_literal(t.v) in v_def) = 0) then
    alter table public.notifications drop constraint if exists notifications_type_check;
    execute format('alter table public.notifications add constraint notifications_type_check check (type in (%s))',
      (select string_agg(quote_literal(t), ', ') from unnest(v_types) t));
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- Delete challenge photos and documents 30 days after the auction ends (the app
-- deletes the files; a job with this name is replaced, not duplicated).
-- -----------------------------------------------------------------------------
select cron.schedule('purge-listing-check-files', '41 4 * * *', $$select public.call_app_job('/api/listing-checks/purge')$$);


-- =============================================================================
-- Migration: 0031_receipts.sql
-- =============================================================================
-- =============================================================================
-- 0031: Receipts for the buyer's premium (DECISIONS.md point 12).
--
-- A payment receipt when a premium is paid in full (one per buyer payment), and a
-- refund receipt for each refund (partial refunds too), referencing the original
-- receipt and the invoice. Numbers run R-<year>-0001, R-<year>-0002, ... per calendar
-- year (Tallinn time), in their own series (not the invoices'), with no gaps: taken in
-- the same transaction that saves the receipt. Each receipt keeps a snapshot of what it
-- shows and can't be changed or deleted, except that its stored PDF's path is filled
-- in once. The PDF is in the private "receipts" bucket; the winner and admins open it
-- through a short-lived signed link made by the server.
-- The winner reads their own receipts; everything else is server-side (service role).
-- Idempotent: safe to run more than once. Nothing is dropped.
-- =============================================================================

create table if not exists public.receipt_counters (
  year        int primary key,
  last_number int not null default 0
);
alter table public.receipt_counters enable row level security;
revoke all on public.receipt_counters from anon, authenticated;

create table if not exists public.receipts (
  id                  uuid primary key default gen_random_uuid(),
  number              text not null unique,
  type                text not null check (type in ('payment', 'refund')),
  -- No foreign keys to payments, auctions or users: a receipt must outlive them.
  buyer_payment_id    uuid not null,
  auction_id          uuid not null,
  buyer_id            uuid not null,
  invoice_id          uuid references public.invoices (id),
  -- Refund receipts: the payment receipt they refer to.
  refunds_receipt_id  uuid references public.receipts (id),
  -- Refund receipts: the Stripe refunds they cover (each refund is receipted once).
  stripe_refund_ids   text[] not null default '{}',
  -- Cents, positive for both types (the type says which way the money went).
  amount              bigint not null check (amount > 0),
  currency            text not null default 'EUR' check (currency = 'EUR'),
  net_cents           bigint not null,
  vat_cents           bigint not null,
  vat_rate            numeric(5, 2) not null check (vat_rate >= 0 and vat_rate < 100),
  vat_country         text not null check (vat_country ~ '^[A-Z]{2}$'),
  -- Each card charge (or refund): kind, amount, Stripe references, card brand and last 4.
  charges             jsonb not null default '[]'::jsonb,
  -- What the document shows: payer, payee, references, the line.
  details             jsonb not null default '{}'::jsonb,
  pdf_path            text,
  -- When the money moved (the payment's paid_at, or the refund's time).
  issued_at           timestamptz not null default now(),
  created_at          timestamptz not null default now(),
  constraint receipts_amounts_add_up check (net_cents + vat_cents = amount),
  constraint receipts_refund_refers check ((type = 'payment' and refunds_receipt_id is null) or (type = 'refund' and refunds_receipt_id is not null))
);

create unique index if not exists receipts_one_payment_receipt on public.receipts (buyer_payment_id) where type = 'payment';
create index if not exists receipts_payment_idx on public.receipts (buyer_payment_id, issued_at);
create index if not exists receipts_buyer_idx on public.receipts (buyer_id, issued_at desc);

alter table public.receipts enable row level security;
revoke all on public.receipts from anon, authenticated;
grant select on public.receipts to authenticated;
grant all on public.receipts to service_role;

drop policy if exists "buyers read their receipts" on public.receipts;
create policy "buyers read their receipts" on public.receipts
  for select to authenticated using (buyer_id = auth.uid());

-- Issued receipts are final; only the stored PDF's path is filled in, once.
create or replace function public.receipts_immutable()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'UPDATE' and old.pdf_path is null and new.pdf_path is not null
     and (to_jsonb(new) - 'pdf_path') = (to_jsonb(old) - 'pdf_path') then
    return new;
  end if;
  raise exception 'Receipts can''t be changed or deleted. Issue a refund receipt instead.';
end $$;

drop trigger if exists receipts_immutable on public.receipts;
create trigger receipts_immutable
  before update or delete on public.receipts
  for each row execute function public.receipts_immutable();

-- -----------------------------------------------------------------------------
-- issue_receipt: takes the next number and saves the receipt in one transaction.
-- Payment receipts: a second call returns the receipt already issued. Refund
-- receipts: refunds that already have a receipt are left out; if none is left,
-- nothing is issued (null).
-- -----------------------------------------------------------------------------
create or replace function public.issue_receipt(
  p_type text,
  p_buyer_payment_id uuid,
  p_auction_id uuid,
  p_buyer_id uuid,
  p_invoice_id uuid,
  p_refunds_receipt_id uuid,
  p_stripe_refund_ids text[],
  p_amount bigint,
  p_net_cents bigint,
  p_vat_cents bigint,
  p_vat_rate numeric,
  p_vat_country text,
  p_charges jsonb,
  p_details jsonb,
  p_issued_at timestamptz
) returns public.receipts
language plpgsql security definer set search_path = public as $$
declare
  v_receipt public.receipts;
  v_year int := extract(year from (now() at time zone 'Europe/Tallinn'))::int;
  v_n int;
begin
  -- One caller at a time per payment.
  perform pg_advisory_xact_lock(hashtextextended('receipt:' || p_buyer_payment_id::text, 0));

  if p_type = 'payment' then
    select * into v_receipt from public.receipts where buyer_payment_id = p_buyer_payment_id and type = 'payment';
    if found then
      return v_receipt;
    end if;
  elsif exists (
    select 1 from public.receipts
     where buyer_payment_id = p_buyer_payment_id and type = 'refund' and stripe_refund_ids && coalesce(p_stripe_refund_ids, '{}')
  ) then
    -- These refunds (or some of them) already have a receipt: the caller leaves them out.
    return null;
  end if;

  insert into public.receipt_counters (year, last_number) values (v_year, 1)
  on conflict (year) do update set last_number = public.receipt_counters.last_number + 1
  returning last_number into v_n;

  insert into public.receipts (
    number, type, buyer_payment_id, auction_id, buyer_id, invoice_id, refunds_receipt_id, stripe_refund_ids,
    amount, net_cents, vat_cents, vat_rate, vat_country, charges, details, issued_at
  ) values (
    'R-' || v_year || '-' || lpad(v_n::text, 4, '0'), p_type, p_buyer_payment_id, p_auction_id, p_buyer_id,
    p_invoice_id, p_refunds_receipt_id, coalesce(p_stripe_refund_ids, '{}'), p_amount, p_net_cents, p_vat_cents,
    p_vat_rate, p_vat_country, coalesce(p_charges, '[]'::jsonb), coalesce(p_details, '{}'::jsonb), coalesce(p_issued_at, now())
  ) returning * into v_receipt;

  return v_receipt;
end $$;

revoke all on function public.issue_receipt(text, uuid, uuid, uuid, uuid, uuid, text[], bigint, bigint, bigint, numeric, text, jsonb, jsonb, timestamptz)
  from public, anon, authenticated;
grant execute on function public.issue_receipt(text, uuid, uuid, uuid, uuid, uuid, text[], bigint, bigint, bigint, numeric, text, jsonb, jsonb, timestamptz)
  to service_role;

-- -----------------------------------------------------------------------------
-- Storage: the PDFs, private (no member access; the server makes signed links).
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('receipts', 'receipts', false, 5242880, array['application/pdf'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- -----------------------------------------------------------------------------
-- Notifications ("receipt_ready", emailed when email is set up). Widen-only.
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
      'receipt_ready'];
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  if v_def is null or exists (select 1 from unnest(v_types) as t(v) where position(quote_literal(t.v) in v_def) = 0) then
    alter table public.notifications drop constraint if exists notifications_type_check;
    execute format('alter table public.notifications add constraint notifications_type_check check (type in (%s))',
      (select string_agg(quote_literal(t), ', ') from unnest(v_types) t));
  end if;
end $$;

-- Emailed types (0028): receipts too.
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
    when 'receipt_ready' then true
    else false
  end;
$$;


-- =============================================================================
-- Migration: 0032_receipt_emails.sql
-- =============================================================================
-- =============================================================================
-- 0032: One email for a paid premium, with both documents (DECISIONS.md point 15).
--
-- The "premium paid" email now carries the invoice and the receipt, so a payment
-- receipt no longer gets an email of its own (its bell notification stays). Refund
-- receipts are still emailed (with the credit note after a full refund).
--
-- Idempotent: safe to run more than once. Nothing is dropped.
-- =============================================================================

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
    else false
  end;
$$;


-- =============================================================================
-- Migration: 0033_photos_code.sql
-- =============================================================================
-- =============================================================================
-- 0033: The code the challenge photos were taken with (DECISIONS.md point 16).
--
-- The registration certificate can be added any time, before or after the photos.
-- The checks compare the code on the photos with the code they were taken with,
-- not with the latest code, so asking for a new code later doesn't make the photos
-- already sent fail. Older rows keep null and fall back to the latest code.
--
-- Idempotent: safe to run more than once. Nothing is dropped.
-- =============================================================================

alter table public.listing_verifications add column if not exists photos_code text;


-- =============================================================================
-- Migration: 0034_listing_edits.sql
-- =============================================================================
-- =============================================================================
-- 0034: The seller corrects their listing while it's in review (DECISIONS.md point 17).
--
-- - listing_edits (admin-only): every change a seller saves, field by field, with the
--   value before and after, so admins see what changed after the checks or a review.
-- - "listing_edited" notification for admins, when an edit undoes the content approval.
--
-- Photos aren't edited by sellers (they are what the listing is checked against).
-- Every write goes through the server (service role). Idempotent: safe to run more
-- than once. Nothing is dropped.
-- =============================================================================

create table if not exists public.listing_edits (
  id          uuid primary key default gen_random_uuid(),
  auction_id  uuid not null references public.auctions (id) on delete cascade,
  seller_id   uuid not null references public.profiles (id),
  -- { "<field>": { "from": ..., "to": ... }, ... }
  changes     jsonb not null,
  -- What the edit did: the checks ran again, the content approval was undone.
  rechecked   boolean not null default false,
  approval_undone boolean not null default false,
  created_at  timestamptz not null default now()
);
create index if not exists listing_edits_auction_idx on public.listing_edits (auction_id, created_at desc);

alter table public.listing_edits enable row level security;
revoke all on public.listing_edits from anon, authenticated;
grant all on public.listing_edits to service_role;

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
      'receipt_ready', 'listing_edited'];
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  if v_def is null or exists (select 1 from unnest(v_types) as t(v) where position(quote_literal(t.v) in v_def) = 0) then
    alter table public.notifications drop constraint if exists notifications_type_check;
    execute format('alter table public.notifications add constraint notifications_type_check check (type in (%s))',
      (select string_agg(quote_literal(t), ', ') from unnest(v_types) t));
  end if;
end $$;


-- =============================================================================
-- Migration: 0035_premium_seats.sql
-- =============================================================================
-- =============================================================================
-- 0035: Premium seats in the home page's featured carousel (DECISIONS.md point 9).
--
-- A live auction with a premium seat (premium_seat_until in the future) is shown in
-- the featured carousel, always labelled "Featured". For now admins set it by hand
-- (source 'admin', logged in admin_actions); paid seats ('paid') come later.
-- Both columns are public like the rest of the auction row (the label is public);
-- only the server (service role) writes them: they aren't in the sellers' column grants.
--
-- Idempotent: safe to run more than once. Nothing is dropped.
-- =============================================================================

alter table public.auctions add column if not exists premium_seat_until timestamptz;
alter table public.auctions add column if not exists premium_seat_source text;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.auctions'::regclass and conname = 'auctions_premium_seat_source_check') then
    alter table public.auctions add constraint auctions_premium_seat_source_check
      check (premium_seat_source is null or premium_seat_source in ('paid', 'admin'));
  end if;
end $$;

create index if not exists auctions_premium_seat_idx on public.auctions (premium_seat_until) where premium_seat_until is not null;


-- =============================================================================
-- Migration: 0036_premium_seat_purchases.sql
-- =============================================================================
-- =============================================================================
-- 0036: Sellers buy a premium seat (DECISIONS.md points 9 and 11).
--
-- - site_settings: admin-editable settings; here the premium seat's price (EUR, VAT
--   included, default 29) and how many paid seats may be active at once (default 5).
-- - premium_seat_purchases: one row per purchase attempt (one-time Stripe
--   PaymentIntent, automatic capture): pending → paid → maybe refunded. The invoice and
--   receipt use the purchase's id where the buyer's premium uses the payment's id.
-- - premium_seat_waitlist: sellers who asked to be told when a featured place frees up.
-- - Notifications: premium_seat_paid, premium_seat_refunded, premium_seat_available.
--
-- Everything is server-side (service role); members have no access. Idempotent: safe
-- to run more than once. Nothing is dropped.
-- =============================================================================

create table if not exists public.site_settings (
  key         text primary key,
  value       jsonb not null,
  updated_at  timestamptz not null default now(),
  updated_by  uuid references public.profiles (id)
);
alter table public.site_settings enable row level security;
revoke all on public.site_settings from anon, authenticated;
grant all on public.site_settings to service_role;

insert into public.site_settings (key, value) values
  ('premium_seat_price_eur', '29'::jsonb),
  ('premium_seat_limit', '5'::jsonb)
on conflict (key) do nothing;

create table if not exists public.premium_seat_purchases (
  id                 uuid primary key default gen_random_uuid(),
  auction_id         uuid not null references public.auctions (id) on delete cascade,
  seller_id          uuid not null references public.profiles (id),
  -- Cents, VAT included (the rate of the country the car is in, as for the buyer's premium).
  amount_cents       integer not null check (amount_cents > 0),
  status             text not null default 'pending' check (status in ('pending', 'paid', 'failed', 'refunded', 'canceled')),
  payment_intent_id  text unique,
  paid_at            timestamptz,
  refunded_at        timestamptz,
  refund_id          text,
  refund_reason      text,
  refunded_by        uuid references public.profiles (id),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists premium_seat_purchases_auction_idx on public.premium_seat_purchases (auction_id, created_at desc);
create index if not exists premium_seat_purchases_status_idx on public.premium_seat_purchases (status, paid_at desc);
-- One paid seat per auction.
-- (Migration 0056 replaces this index with one that covers only active seats; on a re-run the old one is not made again.)
do $$
begin
  if to_regclass('public.premium_seat_purchases_one_active_paid') is null then
    create unique index if not exists premium_seat_purchases_one_paid on public.premium_seat_purchases (auction_id) where status = 'paid';
  end if;
end $$;

drop trigger if exists premium_seat_purchases_touch on public.premium_seat_purchases;
create trigger premium_seat_purchases_touch before update on public.premium_seat_purchases
  for each row execute function public.touch_updated_at();

alter table public.premium_seat_purchases enable row level security;
revoke all on public.premium_seat_purchases from anon, authenticated;
grant all on public.premium_seat_purchases to service_role;

create table if not exists public.premium_seat_waitlist (
  auction_id   uuid primary key references public.auctions (id) on delete cascade,
  seller_id    uuid not null references public.profiles (id),
  created_at   timestamptz not null default now(),
  notified_at  timestamptz
);
alter table public.premium_seat_waitlist enable row level security;
revoke all on public.premium_seat_waitlist from anon, authenticated;
grant all on public.premium_seat_waitlist to service_role;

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
      'premium_seat_paid', 'premium_seat_refunded', 'premium_seat_available'];
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  if v_def is null or exists (select 1 from unnest(v_types) as t(v) where position(quote_literal(t.v) in v_def) = 0) then
    alter table public.notifications drop constraint if exists notifications_type_check;
    execute format('alter table public.notifications add constraint notifications_type_check check (type in (%s))',
      (select string_agg(quote_literal(t), ', ') from unnest(v_types) t));
  end if;
end $$;


-- =============================================================================
-- Migration: 0037_search_suggestions_current_only.sql
-- =============================================================================
-- 0037: past results are no longer shown publicly (DECISIONS.md point 9), so search
-- suggestions only offer makes and models of upcoming and live listings; a suggestion
-- never leads to "no results" because the only matching car has ended.
-- Safe to run more than once (create or replace); no data changes.

create or replace function public.search_suggestions(p_query text, p_limit int default 6)
returns table (label text, make text, model text, variant text, listing_count bigint)
language plpgsql stable set search_path = public, extensions as $$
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
        where a.status::text in (''upcoming'', ''live'')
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


-- =============================================================================
-- Migration: 0038_sold_prices_signed_in_only.sql
-- =============================================================================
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


-- =============================================================================
-- Migration: 0039_post_auction_sale.sql
-- =============================================================================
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


-- =============================================================================
-- Migration: 0040_support_chat.sql
-- =============================================================================
-- =============================================================================
-- 0040: AI support assistant and support conversations with the Biddr team
-- (DECISIONS.md point 19).
--
-- - support_chats / support_chat_messages: conversations with the assistant. Signed-in
--   members' chats carry their user id; signed-out visitors' chats carry only a hash of a
--   random browser token. Messages are stored masked (card numbers, passwords, ID numbers
--   removed). Tokens and the estimated cost are kept per answer for the monthly budget.
--   Kept for 90 days, then deleted by purge_support_chats() (daily, pg_cron).
-- - chatbot_budget_alerts: one 80% and one 100% alert to admins per month.
-- - support_threads / support_messages: "Talk to the Biddr team". A member's conversation
--   with the team (every admin can reply, shown as "Biddr team"), started from the
--   assistant with a short summary. Shown in Messages and in Admin → Messages → Support.
--   These are separate from conversations (0026), which always belong to one car and its
--   seller.
-- RLS: members read only their own rows; every write goes through the server (service
-- role) after its own checks; admins work through the service role.
--
-- Idempotent: safe to run more than once. Nothing is dropped. place_bid is not touched.
-- =============================================================================

create table if not exists public.support_chats (
  id               uuid primary key,                      -- made by the server
  user_id          uuid references public.profiles (id) on delete cascade,
  visitor_hash     text,                                  -- signed out: sha-256 of the browser's random token
  created_at       timestamptz not null default now(),
  last_message_at  timestamptz not null default now(),
  turns            integer not null default 0,
  handed_over_at   timestamptz,
  constraint support_chats_owner check (user_id is not null or visitor_hash is not null)
);
create index if not exists support_chats_user_idx on public.support_chats (user_id, last_message_at desc);
create index if not exists support_chats_created_idx on public.support_chats (created_at);

create table if not exists public.support_chat_messages (
  id                  uuid primary key default gen_random_uuid(),
  chat_id             uuid not null references public.support_chats (id) on delete cascade,
  role                text not null check (role in ('user', 'assistant')),
  content             text not null,                      -- masked
  rate_key            text,                               -- user id or hashed IP, for the hourly limit
  failed              boolean not null default false,
  model               text,
  input_tokens        integer not null default 0,
  output_tokens       integer not null default 0,
  cache_read_tokens   integer not null default 0,
  cache_write_tokens  integer not null default 0,
  cost_eur            numeric(12, 6) not null default 0,
  created_at          timestamptz not null default now()
);
create index if not exists support_chat_messages_chat_idx on public.support_chat_messages (chat_id, created_at);
create index if not exists support_chat_messages_rate_idx on public.support_chat_messages (rate_key, created_at) where role = 'user';
create index if not exists support_chat_messages_month_idx on public.support_chat_messages (created_at) where role = 'assistant';

create table if not exists public.chatbot_budget_alerts (
  month          text primary key,                         -- 'YYYY-MM' (UTC)
  alerted_80_at  timestamptz,
  alerted_100_at timestamptz
);

create table if not exists public.support_threads (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null references public.profiles (id) on delete cascade,
  chat_id            uuid references public.support_chats (id) on delete set null,
  summary            text not null,
  status             text not null default 'open' check (status in ('open', 'closed')),
  created_at         timestamptz not null default now(),
  last_message_at    timestamptz not null default now(),
  user_last_read_at  timestamptz,
  team_last_read_at  timestamptz
);
create index if not exists support_threads_user_idx on public.support_threads (user_id, last_message_at desc);
create index if not exists support_threads_open_idx on public.support_threads (status, last_message_at desc);

create table if not exists public.support_messages (
  id          uuid primary key default gen_random_uuid(),
  thread_id   uuid not null references public.support_threads (id) on delete cascade,
  sender_id   uuid references public.profiles (id) on delete set null,
  sender_role text not null check (sender_role in ('member', 'team')),
  body        text not null check (char_length(body) between 1 and 4000),
  created_at  timestamptz not null default now()
);
create index if not exists support_messages_thread_idx on public.support_messages (thread_id, created_at);

alter table public.support_chats enable row level security;
alter table public.support_chat_messages enable row level security;
alter table public.chatbot_budget_alerts enable row level security;
alter table public.support_threads enable row level security;
alter table public.support_messages enable row level security;
revoke all on public.support_chats, public.support_chat_messages, public.chatbot_budget_alerts,
  public.support_threads, public.support_messages from anon, authenticated;
grant select on public.support_chats, public.support_chat_messages, public.support_threads, public.support_messages to authenticated;
grant all on public.support_chats, public.support_chat_messages, public.chatbot_budget_alerts,
  public.support_threads, public.support_messages to service_role;

drop policy if exists "members read their own assistant chats" on public.support_chats;
create policy "members read their own assistant chats" on public.support_chats
  for select to authenticated using (user_id = auth.uid());
drop policy if exists "members read their own assistant messages" on public.support_chat_messages;
create policy "members read their own assistant messages" on public.support_chat_messages
  for select to authenticated using (exists (select 1 from public.support_chats c where c.id = chat_id and c.user_id = auth.uid()));
drop policy if exists "members read their own support threads" on public.support_threads;
create policy "members read their own support threads" on public.support_threads
  for select to authenticated using (user_id = auth.uid());
drop policy if exists "members read their own support messages" on public.support_messages;
create policy "members read their own support messages" on public.support_messages
  for select to authenticated using (exists (select 1 from public.support_threads t where t.id = thread_id and t.user_id = auth.uid()));

-- This month's estimated assistant cost in euros (UTC month), for the budget.
create or replace function public.chatbot_month_cost()
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(cost_eur), 0) from public.support_chat_messages
   where role = 'assistant' and created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc';
$$;
revoke all on function public.chatbot_month_cost() from public, anon, authenticated;
grant execute on function public.chatbot_month_cost() to service_role;

-- Conversations with the assistant older than 90 days are deleted (their messages with them).
-- Support threads with the team stay: they're part of Messages.
create or replace function public.purge_support_chats()
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_count integer;
begin
  delete from public.support_chats where created_at < now() - interval '90 days';
  get diagnostics v_count = row_count;
  return v_count;
end $$;
revoke all on function public.purge_support_chats() from public, anon, authenticated;
grant execute on function public.purge_support_chats() to service_role;

select cron.schedule('purge-support-chats', '17 3 * * *', $$select public.purge_support_chats()$$);

-- Notifications (widen-only): support handovers and messages, team replies, budget alerts.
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
      'support_handover', 'support_message', 'support_reply', 'chatbot_budget'];
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  if v_def is null or exists (select 1 from unnest(v_types) as t(v) where position(quote_literal(t.v) in v_def) = 0) then
    alter table public.notifications drop constraint if exists notifications_type_check;
    execute format('alter table public.notifications add constraint notifications_type_check check (type in (%s))',
      (select string_agg(quote_literal(t), ', ') from unnest(v_types) t));
  end if;
end $$;


-- =============================================================================
-- Migration: 0041_support_internal_notes.sql
-- =============================================================================
-- =============================================================================
-- 0041: internal notes in support conversations (chatbot contact link).
--
-- A member who asks for the Biddr team from the assistant gets a support conversation.
-- The assistant chat is attached to it as an internal note (support_messages.internal),
-- so the admins have the context. Members must never see those notes: the member read
-- policy from 0040 is replaced with one that excludes them. Admins read through the service
-- role and see everything.
--
-- Idempotent: safe to run more than once. Nothing is dropped except the 0040 member read
-- policy, which is recreated without the internal rows.
-- =============================================================================

alter table public.support_messages add column if not exists internal boolean not null default false;

drop policy if exists "members read their own support messages" on public.support_messages;
create policy "members read their own support messages" on public.support_messages
  for select to authenticated
  using (
    not internal
    and exists (select 1 from public.support_threads t where t.id = thread_id and t.user_id = auth.uid())
  );


-- =============================================================================
-- Migration: 0042_support_note_fix.sql
-- =============================================================================
-- =============================================================================
-- 0042: the admin note on conversations started from the assistant (after 0041).
--
-- - support_messages.chat_id: the assistant chat an internal note came from. Admins read the
--   chat's questions and answers from it (kept 90 days, then purged with the chat: the link
--   is then set to null and the note says the conversation is no longer available).
-- - The note's text is "Started from the Biddr assistant". Earlier notes held a copy of the
--   chat or "The member asked to talk to the Biddr team…": they're rewritten to the new text,
--   and an earlier note gets the chat of its conversation when that conversation has one.
--
-- Idempotent: safe to run more than once. Nothing is dropped.
-- =============================================================================

alter table public.support_messages add column if not exists chat_id uuid references public.support_chats (id) on delete set null;

update public.support_messages
set body = 'Started from the Biddr assistant'
where internal
  and (
    body like 'Assistant chat, for context%'
    or body like 'The member asked to talk to the Biddr team from the assistant%'
    or body like 'The member asked for the Biddr team from the assistant%'
  )
  and body <> 'Started from the Biddr assistant';

update public.support_messages m
set chat_id = t.chat_id
from public.support_threads t
where m.thread_id = t.id
  and m.internal
  and m.chat_id is null
  and t.chat_id is not null;


-- =============================================================================
-- Migration: 0043_business_sellers.sql
-- =============================================================================
-- Business sellers (DECISIONS.md point 20): a business profile kept once per member, a light
-- check by the team, and the VAT treatment of a business's car price. Idempotent; nothing is
-- dropped or rewritten.

-- -----------------------------------------------------------------------------
-- The business profile. One row per member who sells as a business. Private: the
-- owner reads their own row, admins read through the service role; every write goes
-- through server actions with the service role after the caller was checked.
-- -----------------------------------------------------------------------------
create table if not exists public.business_profiles (
  user_id                     uuid primary key references public.profiles (id) on delete cascade,
  company_name                text not null,
  registry_code               text not null,
  country                     text not null,
  address                     text not null,
  email                       text not null,
  phone                       text not null,
  vat_number                  text,
  vat_status                  text,
  vat_name                    text,
  vat_checked_at              timestamptz,
  eu_law_confirmed_at         timestamptz not null,
  consumer_notice_confirmed_at timestamptz not null,
  status                      text not null default 'not_checked',
  status_reason               text,
  checked_at                  timestamptz,
  checked_by                  uuid references public.profiles (id),
  checklist                   jsonb not null default '{}'::jsonb,
  authorisation_path          text,
  submitted_at                timestamptz not null default now(),
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.business_profiles'::regclass
                  and conname = 'business_profiles_status_check') then
    alter table public.business_profiles add constraint business_profiles_status_check
      check (status in ('not_checked', 'checked', 'needs_changes'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.business_profiles'::regclass
                  and conname = 'business_profiles_vat_status_check') then
    alter table public.business_profiles add constraint business_profiles_vat_status_check
      check (vat_status is null or vat_status in ('valid', 'invalid', 'unavailable'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.business_profiles'::regclass
                  and conname = 'business_profiles_country_eu_check') then
    alter table public.business_profiles add constraint business_profiles_country_eu_check
      check (country in (
        'AT','BE','BG','HR','CY','CZ','DK','EE','FI','FR','DE','GR','HU','IE',
        'IT','LV','LT','LU','MT','NL','PL','PT','RO','SK','SI','ES','SE'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.business_profiles'::regclass
                  and conname = 'business_profiles_lengths_check') then
    alter table public.business_profiles add constraint business_profiles_lengths_check
      check (char_length(company_name) between 1 and 120
         and char_length(registry_code) between 1 and 40
         and char_length(address) between 1 and 300
         and char_length(email) between 3 and 200
         and char_length(phone) between 3 and 40
         and (vat_number is null or char_length(vat_number) between 4 and 20)
         and (status_reason is null or char_length(status_reason) <= 1000));
  end if;
end $$;

alter table public.business_profiles enable row level security;
revoke all on public.business_profiles from anon, authenticated;
grant select on public.business_profiles to authenticated;
grant all on public.business_profiles to service_role;

drop policy if exists "business profiles: owner reads" on public.business_profiles;
create policy "business profiles: owner reads" on public.business_profiles
  for select to authenticated using (user_id = auth.uid());

-- -----------------------------------------------------------------------------
-- The authorisation document (private bucket): <user id>/<file>. Owners upload, read
-- and delete inside their own folder; the team reads through signed URLs made server-side.
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('business-uploads', 'business-uploads', false, 10485760,
        array['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "business uploads: owners upload" on storage.objects;
create policy "business uploads: owners upload" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'business-uploads' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "business uploads: owners delete" on storage.objects;
create policy "business uploads: owners delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'business-uploads' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "business uploads: owners read own folder" on storage.objects;
create policy "business uploads: owners read own folder" on storage.objects
  for select to authenticated
  using (bucket_id = 'business-uploads' and (storage.foldername(name))[1] = auth.uid()::text);

-- -----------------------------------------------------------------------------
-- VAT on a business's car price: "includes_vat" or "margin_scheme". Null for private
-- sellers and for listings made before this migration.
-- -----------------------------------------------------------------------------
alter table public.auctions add column if not exists vat_treatment text;
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.auctions'::regclass
                  and conname = 'auctions_vat_treatment_check') then
    alter table public.auctions add constraint auctions_vat_treatment_check
      check (vat_treatment is null or vat_treatment in ('includes_vat', 'margin_scheme'));
  end if;
end $$;

grant insert (vat_treatment) on public.auctions to authenticated;
grant update (vat_treatment) on public.auctions to authenticated;

-- -----------------------------------------------------------------------------
-- Notifications (widen-only): business profile submitted / checked / needs changes.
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
      'business_submitted', 'business_checked', 'business_needs_changes'];
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  if v_def is null or exists (select 1 from unnest(v_types) as t(v) where position(quote_literal(t.v) in v_def) = 0) then
    alter table public.notifications drop constraint if exists notifications_type_check;
    execute format('alter table public.notifications add constraint notifications_type_check check (type in (%s))',
      (select string_agg(quote_literal(t), ', ') from unnest(v_types) t));
  end if;
end $$;


-- =============================================================================
-- Migration: 0044_hold_full_buyer_fee.sql
-- =============================================================================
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


-- =============================================================================
-- Migration: 0045_legal_acceptance.sql
-- =============================================================================
-- =============================================================================
-- Legal documents and acceptances.
--  * legal_documents: which text of the Terms, the Bidding Terms and the Privacy Policy
--    was published when (and from when it applies). Not shown to users as a version label.
--  * legal_acceptances: who accepted which text, when and where (sign-up, re-acceptance,
--    listing, first bid, the bid-by-bid withdrawal acknowledgement of Bidding Terms section 7).
--  * auctions remember which texts applied when the auction was scheduled.
--  * A bid needs the withdrawal acknowledgement for that auction (Bidding Terms section 7).
-- Idempotent: safe to run more than once. Drops no tables, columns or data.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Published texts
-- -----------------------------------------------------------------------------
create table if not exists public.legal_documents (
  id             uuid primary key default gen_random_uuid(),
  doc            text not null check (doc in ('terms', 'bidding', 'privacy')),
  published_at   timestamptz not null default now(),
  effective_at   timestamptz not null default now(),
  notice_sent_at timestamptz,
  published_by   uuid references public.profiles(id) on delete set null
);
create index if not exists legal_documents_doc_effective_idx on public.legal_documents (doc, effective_at desc);

alter table public.legal_documents enable row level security;
drop policy if exists "legal documents are public" on public.legal_documents;
create policy "legal documents are public" on public.legal_documents for select to anon, authenticated using (true);
grant select on public.legal_documents to anon, authenticated;

-- -----------------------------------------------------------------------------
-- Acceptances
-- -----------------------------------------------------------------------------
create table if not exists public.legal_acceptances (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  doc         text not null check (doc in ('terms', 'bidding', 'privacy')),
  document_id uuid references public.legal_documents(id) on delete set null,
  context     text not null check (context in ('signup', 'reaccept', 'sell', 'bidding', 'bidding_withdrawal')),
  auction_id  uuid references public.auctions(id) on delete set null,
  accepted_at timestamptz not null default now()
);
create index if not exists legal_acceptances_user_doc_idx on public.legal_acceptances (user_id, doc, accepted_at desc);
-- One withdrawal acknowledgement per member and auction.
create unique index if not exists legal_acceptances_withdrawal_uniq
  on public.legal_acceptances (user_id, auction_id) where context = 'bidding_withdrawal';

alter table public.legal_acceptances enable row level security;
drop policy if exists "members read their own acceptances" on public.legal_acceptances;
create policy "members read their own acceptances" on public.legal_acceptances for select to authenticated using (user_id = auth.uid());
grant select on public.legal_acceptances to authenticated;

-- Bidders accepted the bidding terms before this table existed: keep that on record.
insert into public.legal_acceptances (user_id, doc, document_id, context, accepted_at)
select p.id, 'bidding', null, 'bidding', p.bidding_terms_accepted_at
  from public.profiles p
 where p.bidding_terms_accepted_at is not null
   and not exists (select 1 from public.legal_acceptances a where a.user_id = p.id and a.doc = 'bidding' and a.context = 'bidding');

-- -----------------------------------------------------------------------------
-- The text that applies now
-- -----------------------------------------------------------------------------
create or replace function public.current_legal_document_id(p_doc text)
returns uuid language sql stable as $$
  select id from public.legal_documents
   where doc = p_doc and effective_at <= now()
   order by effective_at desc, published_at desc
   limit 1
$$;
grant execute on function public.current_legal_document_id(text) to anon, authenticated, service_role;

-- The bidding terms "version" the bidding requirement compares (0008): the text that applies
-- now, or the draft marker until one is published.
create or replace function public.current_bidding_terms_version()
returns text language sql stable as $$
  select coalesce(public.current_legal_document_id('bidding')::text, '2026-11-draft-1')
$$;
grant execute on function public.current_bidding_terms_version() to anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- legal_status(): does the signed-in member need to accept a newer Terms or Privacy Policy?
-- -----------------------------------------------------------------------------
create or replace function public.legal_status()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_docs text[] := '{}';
  v_doc text;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'P0001';
  end if;
  foreach v_doc in array array['terms', 'privacy'] loop
    v_id := public.current_legal_document_id(v_doc);
    if v_id is not null and not exists (
      select 1 from public.legal_acceptances where user_id = v_uid and doc = v_doc and document_id = v_id
    ) then
      v_docs := v_docs || v_doc;
    end if;
  end loop;
  return jsonb_build_object(
    'needs_reaccept', coalesce(array_length(v_docs, 1), 0) > 0,
    'docs', to_jsonb(v_docs)
  );
end $$;
revoke all on function public.legal_status() from public, anon;
grant execute on function public.legal_status() to authenticated;

-- -----------------------------------------------------------------------------
-- accept_legal(): records that the caller accepted the text that applies now.
-- -----------------------------------------------------------------------------
create or replace function public.accept_legal(p_docs text[], p_context text, p_auction uuid default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_doc text;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'P0001';
  end if;
  if p_context not in ('signup', 'reaccept', 'sell') then
    raise exception 'INVALID_CONTEXT' using errcode = 'P0001';
  end if;
  if p_docs is null or coalesce(array_length(p_docs, 1), 0) = 0 or not (p_docs <@ array['terms', 'privacy']) then
    raise exception 'INVALID_DOCUMENT' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.profiles where id = v_uid) then
    raise exception 'PROFILE_INCOMPLETE' using errcode = 'P0001';
  end if;
  foreach v_doc in array p_docs loop
    insert into public.legal_acceptances (user_id, doc, document_id, context, auction_id)
    values (v_uid, v_doc, public.current_legal_document_id(v_doc), p_context, p_auction);
  end loop;
end $$;
revoke all on function public.accept_legal(text[], text, uuid) from public, anon;
grant execute on function public.accept_legal(text[], text, uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- accept_bidding_terms() (0008) also keeps the acceptance on record.
-- -----------------------------------------------------------------------------
create or replace function public.accept_bidding_terms(p_version text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'P0001';
  end if;
  if p_version is distinct from public.current_bidding_terms_version() then
    raise exception 'TERMS_VERSION_MISMATCH' using errcode = 'P0001';
  end if;

  update public.profiles
     set bidding_terms_version     = p_version,
         bidding_terms_accepted_at = now(),
         age_confirmed_at          = now()
   where id = v_uid;
  if not found then
    raise exception 'PROFILE_INCOMPLETE' using errcode = 'P0001';
  end if;

  insert into public.legal_acceptances (user_id, doc, document_id, context)
  values (v_uid, 'bidding', public.current_legal_document_id('bidding'), 'bidding');

  return public.bidder_status();
end $$;
revoke all on function public.accept_bidding_terms(text) from public, anon;
grant execute on function public.accept_bidding_terms(text) to authenticated;

-- -----------------------------------------------------------------------------
-- Bidding Terms section 7: the member asks Biddr to start the service at once and
-- acknowledges that the right of withdrawal ends when the auction ends. One
-- acknowledgement per auction, before the first bid on it.
-- -----------------------------------------------------------------------------
create or replace function public.acknowledge_withdrawal(p_auction uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.auctions where id = p_auction) then
    raise exception 'AUCTION_NOT_FOUND' using errcode = 'P0001';
  end if;
  insert into public.legal_acceptances (user_id, doc, document_id, context, auction_id)
  values (v_uid, 'bidding', public.current_legal_document_id('bidding'), 'bidding_withdrawal', p_auction)
  on conflict do nothing;
end $$;
revoke all on function public.acknowledge_withdrawal(uuid) from public, anon;
grant execute on function public.acknowledge_withdrawal(uuid) to authenticated;

create or replace function public.bids_require_withdrawal_ack()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_demo boolean;
begin
  if auth.uid() is null then
    return new;
  end if;
  select is_demo into v_demo from public.auctions where id = new.auction_id;
  if coalesce(v_demo, false) then
    return new;
  end if;
  if not exists (
    select 1 from public.legal_acceptances
     where user_id = new.bidder_id and auction_id = new.auction_id and context = 'bidding_withdrawal'
  ) then
    raise exception 'WITHDRAWAL_ACK_REQUIRED' using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists bids_require_withdrawal_ack on public.bids;
create trigger bids_require_withdrawal_ack before insert on public.bids
  for each row execute function public.bids_require_withdrawal_ack();

-- -----------------------------------------------------------------------------
-- Auctions remember which texts applied when they were scheduled.
-- -----------------------------------------------------------------------------
alter table public.auctions
  add column if not exists terms_document_id         uuid references public.legal_documents(id) on delete set null,
  add column if not exists bidding_terms_document_id uuid references public.legal_documents(id) on delete set null;

create or replace function public.auctions_snapshot_terms()
returns trigger language plpgsql as $$
begin
  if new.status in ('upcoming', 'live') then
    if new.terms_document_id is null then
      new.terms_document_id := public.current_legal_document_id('terms');
    end if;
    if new.bidding_terms_document_id is null then
      new.bidding_terms_document_id := public.current_legal_document_id('bidding');
    end if;
  end if;
  return new;
end $$;

drop trigger if exists auctions_snapshot_terms on public.auctions;
create trigger auctions_snapshot_terms before insert or update of status on public.auctions
  for each row execute function public.auctions_snapshot_terms();


-- =============================================================================
-- Migration: 0046_publish_legal_texts.sql
-- =============================================================================
-- =============================================================================
-- First publication of the Terms and Conditions, Bidding Terms and Privacy Policy
-- (the texts are on the website: content/legal). They apply from now: the site has no
-- real members yet, so no notice period. Idempotent: a document that already has a
-- published row is left alone. Drops nothing.
-- =============================================================================
insert into public.legal_documents (doc, published_at, effective_at)
select d, now(), now()
  from unnest(array['terms', 'bidding', 'privacy']) as d
 where not exists (select 1 from public.legal_documents l where l.doc = d);


-- =============================================================================
-- Migration: 0047_cancellation_fee.sql
-- =============================================================================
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


-- =============================================================================
-- Migration: 0048_listing_reports.sql
-- =============================================================================
-- Reports about a listing (Terms and Conditions section 14: "You can report illegal content or listings
-- using the Report function on a listing"). Anyone can report; Biddr reviews, decides and tells the reporter.
-- Idempotent; nothing is dropped.

create table if not exists public.listing_reports (
  id uuid primary key default gen_random_uuid(),
  auction_id uuid not null references public.auctions(id) on delete cascade,
  reporter_id uuid,
  reporter_email text not null check (char_length(reporter_email) between 5 and 254),
  reason text not null check (reason in ('illegal_content', 'stolen_vehicle', 'fraud_or_misleading', 'counterfeit_or_ip', 'other')),
  explanation text not null check (char_length(explanation) between 20 and 2000),
  status text not null default 'open' check (status in ('open', 'resolved')),
  decision text check (decision in ('no_action', 'listing_removed', 'listing_restricted', 'other_action')),
  decision_note text check (decision_note is null or char_length(decision_note) between 3 and 1000),
  decided_by uuid,
  decided_at timestamptz,
  reporter_informed_at timestamptz,
  ip_hash text,
  created_at timestamptz not null default now(),
  check ((status = 'open' and decision is null) or (status = 'resolved' and decision is not null and decision_note is not null))
);

create index if not exists listing_reports_status_idx on public.listing_reports (status, created_at desc);
create index if not exists listing_reports_auction_idx on public.listing_reports (auction_id);
-- One open report per reporter and listing.
create unique index if not exists listing_reports_one_open
  on public.listing_reports (auction_id, lower(reporter_email)) where status = 'open';

alter table public.listing_reports enable row level security;
revoke all on public.listing_reports from anon, authenticated;
grant all on public.listing_reports to service_role;
-- Reports are written by the site's API route (service role); signed-in reporters can see their own.
grant select on public.listing_reports to authenticated;
drop policy if exists "reporters read their listing reports" on public.listing_reports;
create policy "reporters read their listing reports" on public.listing_reports
  for select to authenticated using (reporter_id = auth.uid());

-- -----------------------------------------------------------------------------
-- Privacy Policy section 3: comparing a selfie with an identity document rests on explicit consent.
-- The member ticks a box before Stripe's page opens; the time is kept here.
-- -----------------------------------------------------------------------------
alter table public.profiles add column if not exists identity_selfie_consent_at timestamptz;


-- =============================================================================
-- Migration: 0049_void_bids.sql
-- =============================================================================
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


-- =============================================================================
-- Migration: 0050_close_account.sql
-- =============================================================================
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


-- =============================================================================
-- Migration: 0051_admin_notices.sql
-- =============================================================================
-- =============================================================================
-- 0051: Admin notices and reasons (Terms and Conditions sections 3, 12 and 13, Digital Services Act).
--
-- - Pausing an auction: auctions.paused_at / pause_category (the note goes to the people affected and to the admin log, not onto the public row). While paused no bid is accepted
--   (a trigger on bids), the end time does not pass (advance_auction_states skips paused auctions) and the
--   time left is kept: admin_resume_auction() moves the end time forward by the pause length, and to at least
--   15 minutes from now.
-- - One notification type, admin_notice, carries a statement of reasons (what was decided, the reason, what it
--   means, how to challenge it). Blocks (account_blocked) and "needs changes" on a business profile are emailed too.
-- - Business sellers: status 'suspended' (immediate) and 'terminated'; terms_notice: terminates_at is the end of the
--   30 days' notice, after which a daily job sets 'terminated'.
--
-- Idempotent: safe to run more than once. Nothing is dropped.
-- =============================================================================

alter table public.auctions add column if not exists paused_at timestamptz;
alter table public.auctions add column if not exists pause_category text;

alter table public.business_profiles add column if not exists suspended_at timestamptz;
alter table public.business_profiles add column if not exists terminates_at timestamptz;
alter table public.business_profiles add column if not exists terminated_at timestamptz;

do $$
declare v_def text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.business_profiles'::regclass and conname = 'business_profiles_status_check';
  if v_def is null or position('terminated' in v_def) = 0 then
    alter table public.business_profiles drop constraint if exists business_profiles_status_check;
    alter table public.business_profiles add constraint business_profiles_status_check
      check (status in ('not_checked', 'checked', 'needs_changes', 'suspended', 'terminated'));
  end if;
end $$;

-- Paused auctions don't end: same as before, plus "paused_at is null".
create or replace function public.advance_auction_states()
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.auctions
     set status = 'live'
   where status = 'upcoming' and starts_at <= now();

  update public.auctions a
     set status = case
                    when a.bid_count = 0 then 'ended'::public.auction_status
                    when a.reserve_met   then 'sold'::public.auction_status
                    else 'reserve_not_met'::public.auction_status
                  end
    from (select id from public.auctions
           where status = 'live' and ends_at <= now() and paused_at is null
           for update skip locked) due
   where a.id = due.id
     and a.ends_at <= now()
     and a.paused_at is null;
end $$;

-- No bid is accepted while an auction is paused.
create or replace function public.bids_refuse_when_paused()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.auctions where id = new.auction_id and paused_at is not null) then
    raise exception 'AUCTION_PAUSED' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists bids_refuse_when_paused on public.bids;
create trigger bids_refuse_when_paused before insert on public.bids
  for each row execute function public.bids_refuse_when_paused();

create or replace function public.admin_pause_auction(p_auction uuid, p_category text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v public.auctions%rowtype;
begin
  select * into v from public.auctions where id = p_auction for update;
  if not found then raise exception 'AUCTION_NOT_FOUND' using errcode = 'P0001'; end if;
  if v.status <> 'live' or v.ends_at is null or v.ends_at <= now() then
    raise exception 'AUCTION_NOT_LIVE' using errcode = 'P0001';
  end if;
  if v.paused_at is not null then raise exception 'ALREADY_PAUSED' using errcode = 'P0001'; end if;
  update public.auctions set paused_at = now(), pause_category = p_category where id = p_auction;
  return jsonb_build_object('paused_at', now(), 'ends_at', v.ends_at);
end $$;

-- Resume: the end time moves forward by the pause length; at least 15 minutes remain.
create or replace function public.admin_resume_auction(p_auction uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v public.auctions%rowtype; v_end timestamptz;
begin
  select * into v from public.auctions where id = p_auction for update;
  if not found then raise exception 'AUCTION_NOT_FOUND' using errcode = 'P0001'; end if;
  if v.status <> 'live' or v.paused_at is null then raise exception 'NOT_PAUSED' using errcode = 'P0001'; end if;
  v_end := greatest(v.ends_at + (now() - v.paused_at), now() + interval '15 minutes');
  update public.auctions set ends_at = v_end, paused_at = null, pause_category = null where id = p_auction;
  return jsonb_build_object('ends_at', v_end, 'paused_for_seconds', extract(epoch from (now() - v.paused_at))::int);
end $$;

revoke all on function public.admin_pause_auction(uuid, text) from public, anon, authenticated;
revoke all on function public.admin_resume_auction(uuid) from public, anon, authenticated;
grant execute on function public.admin_pause_auction(uuid, text) to service_role;
grant execute on function public.admin_resume_auction(uuid) to service_role;

-- Business sellers whose 30 days' notice has run out are terminated (daily).
create or replace function public.business_terminate_due()
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  update public.business_profiles
     set status = 'terminated', terminated_at = now()
   where status = 'checked' and terminates_at is not null and terminates_at <= now();
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.business_terminate_due() from public, anon, authenticated;
grant execute on function public.business_terminate_due() to service_role;
select cron.schedule('business-terminate-due', '17 3 * * *', $$select public.business_terminate_due()$$);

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
      'bid_cancelled', 'result_voided', 'admin_notice'];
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
    when 'admin_notice' then coalesce(p_data->>'kind', '') <> 'listing_report_decision'
    when 'account_blocked' then true
    when 'business_needs_changes' then true
    else false
  end;
$$;


-- =============================================================================
-- Migration: 0052_report_purge.sql
-- =============================================================================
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


-- =============================================================================
-- Migration: 0053_admin_search.sql
-- =============================================================================
-- Admin search (the search field in the admin top bar): members by username, name or email.
-- The email lives in auth.users, which the service role can read but PostgREST cannot filter,
-- so the match runs here. Service role only; the app calls it after checking the caller is an admin.
create or replace function public.admin_search_users(p_query text, p_limit integer default 6)
returns table (id uuid, username text, full_name text, email text)
language sql
stable
security definer
set search_path = public, auth
as $$
  select p.id, p.username, p.full_name, u.email::text
  from public.profiles p
  join auth.users u on u.id = p.id
  where length(trim(p_query)) >= 2
    and (
      p.username ilike '%' || trim(p_query) || '%'
      or p.full_name ilike '%' || trim(p_query) || '%'
      or u.email ilike '%' || trim(p_query) || '%'
    )
  order by (lower(p.username) = lower(trim(p_query)) or lower(u.email) = lower(trim(p_query))) desc, p.username nulls last
  limit greatest(1, least(coalesce(p_limit, 6), 20));
$$;

revoke all on function public.admin_search_users(text, integer) from public, anon, authenticated;
grant execute on function public.admin_search_users(text, integer) to service_role;


-- =============================================================================
-- Migration: 0054_prelaunch_attempts.sql
-- =============================================================================
-- =============================================================================
-- Pre-launch gate (DECISIONS.md point 34): wrong-password tries on /test, to allow 10 per visitor per hour.
-- The visitor is a salted hash of the IP address, never the address. Service role only (no policies, no grants).
-- Idempotent: safe to run more than once. Nothing is dropped.
-- =============================================================================
create table if not exists public.prelaunch_attempts (
  id         bigint generated always as identity primary key,
  ip_hash    text not null,
  created_at timestamptz not null default now()
);

create index if not exists prelaunch_attempts_ip_idx on public.prelaunch_attempts (ip_hash, created_at desc);

alter table public.prelaunch_attempts enable row level security;
revoke all on public.prelaunch_attempts from anon, authenticated;


-- =============================================================================
-- Migration: 0055_launch_signups.sql
-- =============================================================================
-- =============================================================================
-- Launch list (DECISIONS.md point 44): email addresses left on the pre-launch Coming soon page, so everyone can be
-- told once when Biddr opens. One row per address (case-insensitive). Written by the server with the service role
-- only: RLS is on, there are no policies and no grants for visitors, so nobody can read the list from the browser.
-- Idempotent: safe to run more than once. Nothing is dropped.
-- =============================================================================
create table if not exists public.launch_signups (
  id         uuid primary key default gen_random_uuid(),
  email      text not null check (char_length(email) between 3 and 254),
  created_at timestamptz not null default now()
);

create unique index if not exists launch_signups_email_key on public.launch_signups (lower(email));

alter table public.launch_signups enable row level security;
revoke all on public.launch_signups from anon, authenticated;


-- =============================================================================
-- Migration: 0056_premium_seat_safety.sql
-- =============================================================================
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


-- =============================================================================
-- Migration: 0057_staging_test_reset.sql
-- =============================================================================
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


-- =============================================================================
-- Migration: 0058_security_advisor.sql
-- =============================================================================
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


-- =============================================================================
-- Migration: 0059_repair_video.sql
-- =============================================================================
-- 0059: an optional second listing video, "Repair video" (YouTube or Vimeo link, validated in the app like video_url).
-- Shown with the cold start video in the gallery's Video tab. Public, like video_url; written by the server with the
-- other listing columns. Idempotent; nothing is dropped.

alter table public.auctions add column if not exists repair_video_url text;

-- The sell form inserts with the member's own session (column grants apply), so the new column needs the same grants as
-- video_url (0001). The seller's edit while the listing is in review goes through the same grant.
grant insert (repair_video_url) on public.auctions to authenticated;
grant update (repair_video_url) on public.auctions to authenticated;


-- End of setup: 58 migrations applied.
