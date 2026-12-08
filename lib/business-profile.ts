import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { BUSINESS_COLUMNS, type BusinessProfile } from "./business";
import { getAdminSupabase } from "./supabase/server";

/** The member's business profile, or null (service role, limited to this user's row). */
export async function getBusinessProfile(userId: string, db: SupabaseClient = getAdminSupabase()): Promise<BusinessProfile | null> {
  const { data } = await db.from("business_profiles").select(BUSINESS_COLUMNS).eq("user_id", userId).maybeSingle<BusinessProfile>();
  return data ?? null;
}
