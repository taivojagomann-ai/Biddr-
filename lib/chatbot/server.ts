import "server-only";
import { createHash, randomBytes } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import { SUPPORT_EMAIL } from "@/lib/site";
import { CHAT_BUDGET_WARN, CHAT_LIMIT_SIGNED_IN, CHAT_LIMIT_SIGNED_OUT, CHAT_MAX_TURNS } from "./config";

/**
 * Support assistant settings and checks (DECISIONS.md point 19). Environment:
 *   CHATBOT_ANTHROPIC_API_KEY  (falls back to ANTHROPIC_API_KEY)
 *   CHATBOT_MODEL              (default claude-haiku-5-5)
 *   CHATBOT_MONTHLY_BUDGET_EUR (default 20)
 *   SUPPORT_EMAIL              (shown to signed-out visitors)
 *   CHATBOT_ANTHROPIC_BASE_URL (tests only: the local mock; else ANTHROPIC_BASE_URL or the real API)
 */
export const chatSettings = () => ({
  apiKey: process.env.CHATBOT_ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY || "",
  model: process.env.CHATBOT_MODEL || "claude-haiku-5-5",
  budgetEur: Number(process.env.CHATBOT_MONTHLY_BUDGET_EUR || 20) || 20,
});

/** The support address for signed-out visitors: SUPPORT_EMAIL, or the site's placeholder. */
export function supportEmail(): string {
  return process.env.SUPPORT_EMAIL || SUPPORT_EMAIL;
}

export function chatClient(): Anthropic {
  const baseURL = process.env.CHATBOT_ANTHROPIC_BASE_URL || process.env.ANTHROPIC_BASE_URL || undefined;
  return new Anthropic({ apiKey: chatSettings().apiKey, maxRetries: 2, timeout: 60_000, ...(baseURL ? { baseURL } : {}) });
}

export const VISITOR_COOKIE = "biddr_chat_v";
export const newVisitorToken = () => randomBytes(24).toString("base64url");
export const hash = (s: string) => createHash("sha256").update(s).digest("hex");

/** Hourly-limit key: the member, or a salted hash of the visitor's IP address (never the IP itself). */
export function rateKey(userId: string | null, headers: Headers): string {
  if (userId) return `user:${userId}`;
  const ip = (headers.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || headers.get("x-real-ip") || "unknown";
  const salt = process.env.CHATBOT_IP_SALT || process.env.SUPABASE_SERVICE_ROLE_KEY || "biddr";
  return `ip:${hash(`${salt}:${ip}`).slice(0, 32)}`;
}

/** Messages this member or IP sent in the last hour. */
export async function sentLastHour(db: SupabaseClient, key: string): Promise<number> {
  const { count } = await db
    .from("support_chat_messages")
    .select("id", { count: "exact", head: true })
    .eq("rate_key", key)
    .eq("role", "user")
    .gte("created_at", new Date(Date.now() - 3600_000).toISOString());
  return count ?? 0;
}

export const hourlyLimit = (signedIn: boolean) => (signedIn ? CHAT_LIMIT_SIGNED_IN : CHAT_LIMIT_SIGNED_OUT);
export const turnsLeft = (turns: number) => Math.max(0, CHAT_MAX_TURNS - turns);

/** This month's estimated cost in euros. */
export async function monthCost(db: SupabaseClient): Promise<number> {
  const { data } = await db.rpc("chatbot_month_cost");
  const n = Number(data ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/** Tells the admins once a month at 80% and at 100% of the budget. */
export async function budgetAlerts(db: SupabaseClient, spent: number): Promise<void> {
  const { budgetEur } = chatSettings();
  const share = spent / budgetEur;
  if (share < CHAT_BUDGET_WARN) return;
  const month = new Date().toISOString().slice(0, 7);
  await db.from("chatbot_budget_alerts").upsert({ month }, { onConflict: "month", ignoreDuplicates: true });
  for (const [level, column] of [
    [100, "alerted_100_at"],
    [80, "alerted_80_at"],
  ] as const) {
    if (share < level / 100) continue;
    const { data: claimed } = await db
      .from("chatbot_budget_alerts")
      .update({ [column]: new Date().toISOString() })
      .eq("month", month)
      .is(column, null)
      .select("month");
    if (!claimed?.length) continue;
    const { data: admins } = await db.from("profiles").select("id").eq("role", "admin").returns<{ id: string }[]>();
    if (admins?.length) {
      await db.from("notifications").insert(
        admins.map((a) => ({ user_id: a.id, type: "chatbot_budget", data: { percent: level, spent: Math.round(spent * 100) / 100, budget: budgetEur } })),
      );
    }
    // At 100% the 80% alert isn't needed any more.
    if (level === 100) await db.from("chatbot_budget_alerts").update({ alerted_80_at: new Date().toISOString() }).eq("month", month).is("alerted_80_at", null);
    break;
  }
}
