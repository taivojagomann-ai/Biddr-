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
