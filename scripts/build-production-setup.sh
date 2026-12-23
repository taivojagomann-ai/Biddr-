#!/usr/bin/env bash
# Builds supabase/production-setup.sql: one file that creates the whole schema in an EMPTY Supabase project, from
# every migration in order, with no demo or test data (DECISIONS.md point 33).
#
#   bash scripts/build-production-setup.sh           write supabase/production-setup.sql
#   bash scripts/build-production-setup.sh --check   fail if the committed file is out of date (used by CI)
#
# Day to day the "Apply migrations to production" GitHub Action runs the migrations (supabase db push); this file is the
# alternative for a first setup in the SQL Editor. The file's first statements store the two settings the scheduled
# jobs need (the site URL and the CRON_SECRET) in Supabase Vault; the person running it edits those two values first.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
out="$root/supabase/production-setup.sql"
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT

migrations=("$root"/supabase/migrations/*.sql)
count="${#migrations[@]}"

{
  cat <<'HEADER'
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

HEADER
  for f in "${migrations[@]}"; do
    printf '\n-- =============================================================================\n'
    printf -- '-- Migration: %s\n' "$(basename "$f")"
    printf -- '-- =============================================================================\n'
    cat "$f"
    printf '\n'
  done
  printf '\n-- End of setup: %s migrations applied.\n' "$count"
} > "$tmp"

if [ "${1:-}" = "--check" ]; then
  if ! cmp -s "$tmp" "$out"; then
    echo "supabase/production-setup.sql is out of date. Run: npm run build:setup-sql, then commit the file." >&2
    exit 1
  fi
  echo "supabase/production-setup.sql is up to date ($count migrations)."
else
  mv "$tmp" "$out"
  trap - EXIT
  echo "Wrote supabase/production-setup.sql ($count migrations)."
fi
