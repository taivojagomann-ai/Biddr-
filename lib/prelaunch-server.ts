import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { getAdminSupabase } from "@/lib/supabase/server";

/** The password check: both sides are hashed first so the compare is constant-time whatever the lengths are. */
export function passwordMatches(input: string): boolean {
  const expected = process.env.PRELAUNCH_PASSWORD;
  if (!expected) return false;
  const a = createHash("sha256").update(input).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export const MAX_FAILED_TRIES_PER_HOUR = 10;

/** The visitor's IP address, salted and hashed: the address itself is never stored. */
export function ipKey(headers: Headers): string {
  const ip = (headers.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || headers.get("x-real-ip") || "unknown";
  const salt = process.env.CHATBOT_IP_SALT || process.env.CRON_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || "biddr";
  return createHash("sha256").update(`prelaunch:${salt}:${ip}`).digest("hex").slice(0, 32);
}

// Fallback when the table can't be reached (this server only remembers its own tries).
const memory = new Map<string, number[]>();
const memoryTries = (key: string) => {
  const cutoff = Date.now() - 3_600_000;
  const list = (memory.get(key) ?? []).filter((t) => t > cutoff);
  memory.set(key, list);
  return list;
};

/** Wrong passwords this visitor tried in the last hour. */
export async function failedTries(key: string): Promise<number> {
  try {
    const { count, error } = await getAdminSupabase()
      .from("prelaunch_attempts")
      .select("id", { count: "exact", head: true })
      .eq("ip_hash", key)
      .gte("created_at", new Date(Date.now() - 3_600_000).toISOString());
    if (!error && count !== null) return count;
  } catch {
    /* fall through */
  }
  return memoryTries(key).length;
}

export async function recordFailure(key: string): Promise<void> {
  memoryTries(key).push(Date.now());
  try {
    const db = getAdminSupabase();
    await db.from("prelaunch_attempts").insert({ ip_hash: key });
    // Old rows are of no use: keep the table small.
    await db.from("prelaunch_attempts").delete().lt("created_at", new Date(Date.now() - 86_400_000).toISOString());
  } catch {
    /* the in-memory count above still applies */
  }
}
