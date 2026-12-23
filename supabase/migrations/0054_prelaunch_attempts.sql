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
