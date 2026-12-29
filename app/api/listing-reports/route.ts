import { createHash } from "node:crypto";
import { uuidString, z } from "@/lib/zod";
import { LISTING_REPORT_HOURLY_LIMIT, LISTING_REPORT_MAX, LISTING_REPORT_MIN } from "@/lib/listing-reports";
import { getAdminSupabase, getServerSupabase } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({
  auctionId: uuidString(),
  reason: z.enum(["illegal_content", "stolen_vehicle", "fraud_or_misleading", "counterfeit_or_ip", "other"]),
  explanation: z.string().trim().min(LISTING_REPORT_MIN, `Write at least ${LISTING_REPORT_MIN} characters.`).max(LISTING_REPORT_MAX, "Keep it under 2,000 characters."),
  email: z.string().trim().email("Enter a valid email address.").max(254).optional(),
});

/**
 * "Report this listing" (Terms section 14). Anyone can report, signed in or not; we need an email address
 * to tell the reporter the decision (a signed-in member's account address is used). Limited per person and
 * per network address; one open report per person and listing.
 */
export async function POST(req: Request): Promise<Response> {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return Response.json({ error: first?.message ?? "Check the form.", field: String(first?.path[0] ?? "") }, { status: 400 });
  }
  const v = parsed.data;
  const { data: { user } } = await getServerSupabase().auth.getUser();
  const email = (user?.email ?? v.email ?? "").toLowerCase();
  if (!email) return Response.json({ error: "Enter an email address so we can tell you what we decide.", field: "email" }, { status: 400 });

  const db = getAdminSupabase();
  const { data: auction } = await db.from("auctions").select("id, status, is_demo").eq("id", v.auctionId).maybeSingle<{ id: string; status: string; is_demo: boolean }>();
  if (!auction || auction.status === "draft" || auction.status === "rejected") return Response.json({ error: "This listing no longer exists." }, { status: 404 });

  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || "unknown";
  const ipHash = createHash("sha256").update(`${ip}|${process.env.CRON_SECRET ?? ""}`).digest("hex").slice(0, 32);
  const since = new Date(Date.now() - 3_600_000).toISOString();
  const [byIp, byEmail] = await Promise.all([
    db.from("listing_reports").select("id", { count: "exact", head: true }).eq("ip_hash", ipHash).gte("created_at", since),
    db.from("listing_reports").select("id", { count: "exact", head: true }).ilike("reporter_email", email).gte("created_at", since),
  ]);
  if ((byIp.count ?? 0) >= LISTING_REPORT_HOURLY_LIMIT || (byEmail.count ?? 0) >= LISTING_REPORT_HOURLY_LIMIT) {
    return Response.json({ error: "You've sent several reports in the last hour. Try again later, or email support@biddr.org." }, { status: 429 });
  }

  const { error } = await db.from("listing_reports").insert({
    auction_id: v.auctionId,
    reporter_id: user?.id ?? null,
    reporter_email: email,
    reason: v.reason,
    explanation: v.explanation,
    ip_hash: ipHash,
  });
  if (error) {
    if (error.code === "23505") return Response.json({ error: "You've already reported this listing. We'll tell you our decision by email." }, { status: 409 });
    console.error("listing report insert failed", error);
    return Response.json({ error: "We couldn't send the report. Try again, or email support@biddr.org." }, { status: 500 });
  }
  return Response.json({ ok: true });
}
