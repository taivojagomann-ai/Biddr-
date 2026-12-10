import type { SupabaseClient } from "@supabase/supabase-js";

/** The documents a member accepts when signing up or when they change (Bidding Terms are accepted at the first bid). */
export type LegalDoc = "terms" | "bidding" | "privacy";

export type LegalStatus = { needs_reaccept: boolean; docs: ("terms" | "privacy")[] };

/** Does the signed-in member have to accept a newer Terms or Privacy Policy? Null if the check fails. */
export async function getLegalStatus(supabase: SupabaseClient): Promise<LegalStatus | null> {
  const { data, error } = await supabase.rpc("legal_status");
  if (error || !data) return null;
  return data as LegalStatus;
}

/** Has this member ever accepted the Terms and Conditions (at sign-up or later)? */
export async function hasAcceptedTerms(supabase: SupabaseClient, userId: string): Promise<boolean> {
  const { data } = await supabase.from("legal_acceptances").select("id").eq("user_id", userId).eq("doc", "terms").limit(1);
  return (data?.length ?? 0) > 0;
}
