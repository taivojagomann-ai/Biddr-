import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Recent activity for the dashboard and Settings → Activity log: what admins did (admin_actions) and
 * key system events (an auction ended, a buyer's premium was paid).
 */
export type ActivityEntry = {
  id: string;
  at: string;
  what: string;
  by: string;
  href: string | null;
};

const ENDED = ["ended", "sold", "reserve_not_met"] as const;
const ENDED_LABEL: Record<(typeof ENDED)[number], string> = {
  ended: "ended with no bids",
  sold: "sold",
  reserve_not_met: "ended, reserve not met",
};

/** "auction.approve" becomes "Auction approve". */
export function actionLabel(action: string): string {
  const text = action.replace(/[._]+/g, " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export async function recentActivity(db: SupabaseClient, limit = 10): Promise<ActivityEntry[]> {
  const [actions, ended, paid] = await Promise.all([
    db
      .from("admin_actions")
      .select("id, created_at, action, auction_id, admin:profiles!admin_actions_admin_id_fkey(username, full_name), auction:auctions(title)")
      .order("created_at", { ascending: false })
      .limit(limit)
      .returns<{
        id: string; created_at: string; action: string; auction_id: string | null;
        admin: { username: string | null; full_name: string | null } | null;
        auction: { title: string } | null;
      }[]>(),
    db
      .from("auctions")
      .select("id, title, status, ends_at")
      .in("status", [...ENDED])
      .eq("is_demo", false)
      .lte("ends_at", new Date().toISOString())
      .order("ends_at", { ascending: false })
      .limit(limit)
      .returns<{ id: string; title: string; status: (typeof ENDED)[number]; ends_at: string }[]>(),
    db
      .from("buyer_payments")
      .select("id, auction_id, paid_at, premium_amount, auction:auctions(title)")
      .eq("status", "paid")
      .not("paid_at", "is", null)
      .order("paid_at", { ascending: false })
      .limit(limit)
      .returns<{ id: string; auction_id: string; paid_at: string; premium_amount: number; auction: { title: string } | null }[]>(),
  ]);

  const entries: ActivityEntry[] = [
    ...(actions.data ?? []).map((a) => ({
      id: `a-${a.id}`,
      at: a.created_at,
      what: `${actionLabel(a.action)}${a.auction ? `: ${a.auction.title}` : ""}`,
      by: a.admin?.username ?? a.admin?.full_name ?? "An admin",
      href: a.auction_id ? `/admin/auctions/${a.auction_id}` : null,
    })),
    ...(ended.data ?? []).map((a) => ({
      id: `e-${a.id}`,
      at: a.ends_at,
      what: `Auction ${ENDED_LABEL[a.status]}: ${a.title}`,
      by: "System",
      href: `/admin/auctions/${a.id}`,
    })),
    ...(paid.data ?? []).map((p) => ({
      id: `p-${p.id}`,
      at: p.paid_at,
      what: `Buyer's premium paid (€${p.premium_amount}): ${p.auction?.title ?? "auction"}`,
      by: "System",
      href: `/admin/auctions/${p.auction_id}`,
    })),
  ];
  return entries.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}
