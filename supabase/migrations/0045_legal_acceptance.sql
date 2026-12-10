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
