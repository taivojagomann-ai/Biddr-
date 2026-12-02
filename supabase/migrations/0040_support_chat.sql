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
