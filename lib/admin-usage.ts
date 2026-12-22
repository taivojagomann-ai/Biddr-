import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { chatSettings, monthCost } from "@/lib/chatbot/server";

/** AI usage for the dashboard and Settings → Usage and costs (DECISIONS.md points 16 and 19). */
export type AdminUsage = {
  assistant: { chats: number; handovers: number; cost: number; budget: number };
  checks: { listings: number; costUsd: number };
};

export async function getAdminUsage(db: SupabaseClient): Promise<AdminUsage> {
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const [{ data: costRows }, { count: chats }, { count: handovers }, cost] = await Promise.all([
    db
      .from("listing_check_costs")
      .select("auction_id, cost_usd")
      .gte("created_at", new Date(Date.now() - 30 * 86_400_000).toISOString())
      .returns<{ auction_id: string | null; cost_usd: number }[]>(),
    db.from("support_chats").select("id", { count: "exact", head: true }).gte("created_at", monthStart),
    db.from("support_threads").select("id", { count: "exact", head: true }).gte("created_at", monthStart),
    monthCost(db),
  ]);
  return {
    assistant: { chats: chats ?? 0, handovers: handovers ?? 0, cost, budget: chatSettings().budgetEur },
    checks: {
      listings: new Set((costRows ?? []).map((r) => r.auction_id).filter(Boolean)).size,
      costUsd: (costRows ?? []).reduce((sum, r) => sum + Number(r.cost_usd), 0),
    },
  };
}
