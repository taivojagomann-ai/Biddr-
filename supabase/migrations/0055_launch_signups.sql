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
