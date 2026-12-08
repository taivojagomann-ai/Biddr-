import "server-only";
import type { SellerInfo } from "@/components/auction/seller-card";
import { getAdminSupabase, getServerSupabase } from "@/lib/supabase/server";
import type { Auction, Country } from "@/lib/types";

/**
 * The public seller card for an auction. Reads only public columns (profiles'
 * column grants hide full name and phone) with the visitor's own client. The listed and
 * sold counts use the service role (only the number of rows, never a row): signed-out
 * visitors can't read closed auctions (0038), and the counts must be the same for everyone.
 */
export async function loadSellerInfo(
  a: Pick<Auction, "seller_id" | "seller_type" | "dealer_name" | "dealer_registry_code">,
): Promise<SellerInfo> {
  const supabase = getServerSupabase();
  const counts = getAdminSupabase();
  const [{ data: profile }, listedRes, soldRes, businessRes] = await Promise.all([
    supabase
      .from("profiles")
      .select("username, country, created_at, is_verified_seller")
      .eq("id", a.seller_id)
      .maybeSingle<{ username: string | null; country: Country | null; created_at: string; is_verified_seller: boolean | null }>(),
    counts
      .from("auctions")
      .select("id", { count: "exact", head: true })
      .eq("seller_id", a.seller_id)
      .in("status", ["upcoming", "live", "ended", "sold", "reserve_not_met"]),
    counts.from("auctions").select("id", { count: "exact", head: true }).eq("seller_id", a.seller_id).eq("status", "sold"),
    // Only whether the business is checked, never the profile (its address and phone are private).
    a.seller_type === "dealer"
      ? counts.from("business_profiles").select("status").eq("user_id", a.seller_id).maybeSingle<{ status: string }>()
      : Promise.resolve({ data: null }),
  ]);
  return {
    username: profile?.username ?? null,
    country: profile?.country ?? null,
    memberSince: profile?.created_at ?? null,
    sellerType: a.seller_type === "dealer" ? "dealer" : "private",
    dealerName: a.dealer_name,
    dealerRegistryCode: a.dealer_registry_code,
    listed: listedRes.count ?? 0,
    sold: soldRes.count ?? 0,
    verified: profile?.is_verified_seller === true,
    businessChecked: businessRes.data?.status === "checked",
  };
}
