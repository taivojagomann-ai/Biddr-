"use client";
import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";

let client: SupabaseClient | undefined;

/** Singleton browser client so all components share one Realtime socket. */
export function getBrowserSupabase(): SupabaseClient {
  if (!client) {
    client = createBrowserClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    );
  }
  return client;
}

let realtimeAuth: Promise<void> | undefined;

/**
 * Resolves once Realtime carries the signed-in user's token. supabase-js sets it on sign-in
 * and token refresh, but not for a session loaded from cookies on page load, so a channel
 * joined right away joins as a signed-out visitor, and RLS (0038: closed auctions, and
 * private rows) then filters out its events. Join channels after this. Signed out: resolves
 * at once.
 */
export function realtimeAuthReady(): Promise<void> {
  const supabase = getBrowserSupabase();
  realtimeAuth ??= supabase.auth
    .getSession()
    .then(({ data }) => {
      if (data.session) supabase.realtime.setAuth(data.session.access_token);
    })
    .catch(() => undefined);
  return realtimeAuth;
}
