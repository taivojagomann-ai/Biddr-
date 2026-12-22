import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CountKey } from "@/lib/admin-nav";

/**
 * What is waiting for an admin (DECISIONS.md point 32). Only things an admin has to act on are counted
 * here, for the sidebar badges and the dashboard's "Needs your attention"; information-only numbers
 * (live auctions, payments waiting for the buyer) are on the dashboard only. Read with the service role,
 * after the caller is confirmed to be an admin.
 */
export type ActionCount = { count: number; oldest: string | null };
export type AdminCounts = Record<CountKey, ActionCount> & { withdrawals: ActionCount };

const oldestOf = (rows: { created_at: string | null }[] | null): string | null =>
  (rows ?? []).map((r) => r.created_at).filter((v): v is string => Boolean(v)).sort()[0] ?? null;

export async function getAdminCounts(db: SupabaseClient): Promise<AdminCounts> {
  const [review, checks, reports, business, support, cancellations, withdrawals] = await Promise.all([
    db.from("auctions").select("created_at").eq("status", "draft").order("created_at", { ascending: true }).limit(1000),
    db
      .from("listing_verifications")
      .select("auction:auctions!inner(status, created_at)")
      .eq("needs_admin", true)
      .eq("auction.status", "draft")
      .limit(1000)
      .returns<{ auction: { created_at: string } | { created_at: string }[] }[]>(),
    db.from("listing_reports").select("created_at").eq("status", "open").limit(1000),
    db.from("business_profiles").select("created_at:submitted_at").eq("status", "not_checked").limit(1000),
    db.from("support_threads").select("created_at").eq("status", "open").limit(1000),
    db.from("cancellation_cases").select("created_at").eq("status", "draft").limit(1000),
    db
      .from("auction_private")
      .select("auction_id, created_at:withdraw_requested_at, auction:auctions!inner(status)")
      .eq("withdraw_request_status", "pending")
      .eq("auction.status", "live")
      .limit(1000),
  ]);
  const of = (rows: { created_at: string | null }[] | null): ActionCount => ({ count: rows?.length ?? 0, oldest: oldestOf(rows) });
  const checkRows = (checks.data ?? []).map((r) => ({ created_at: (Array.isArray(r.auction) ? r.auction[0] : r.auction)?.created_at ?? null }));
  return {
    review: of(review.data as { created_at: string }[] | null),
    checks: of(checkRows),
    listingReports: of(reports.data as { created_at: string }[] | null),
    business: of(business.data as { created_at: string | null }[] | null),
    support: of(support.data as { created_at: string }[] | null),
    cancellations: of(cancellations.data as { created_at: string }[] | null),
    withdrawals: of(withdrawals.data as unknown as { created_at: string | null }[] | null),
  };
}
