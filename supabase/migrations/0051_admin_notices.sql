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
