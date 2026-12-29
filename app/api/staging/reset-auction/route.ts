import { uuidString, z } from "@/lib/zod";
import { getCurrentAdminId } from "@/lib/admin";
import { getAdminSupabase, getServerSupabase } from "@/lib/supabase/server";
import { resetAuctionForTesting } from "@/lib/test-reset";
import { RESET_MINUTES_MAX, testResetAllowed, testResetRefusal } from "@/lib/test-reset-guard";

export const runtime = "nodejs";

const Body = z.object({ auctionId: uuidString(), minutes: z.number().int().min(1).max(RESET_MINUTES_MAX) });

/** Staging only (DECISIONS.md point 52): 403 on every other site, before anything else is looked at. */
export async function POST(req: Request): Promise<Response> {
  if (!testResetAllowed(process.env.NEXT_PUBLIC_APP_ENV, process.env.STRIPE_SECRET_KEY)) return testResetRefusal();
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: `Choose between 1 and ${RESET_MINUTES_MAX} minutes.` }, { status: 400 });
  const { data: { user } } = await getServerSupabase().auth.getUser();
  if (!user) return Response.json({ error: "Sign in to continue." }, { status: 401 });
  const admin = getAdminSupabase();
  const { data: auction } = await admin.from("auctions").select("seller_id").eq("id", parsed.data.auctionId).maybeSingle<{ seller_id: string }>();
  if (!auction) return Response.json({ error: "This auction no longer exists." }, { status: 404 });
  // Only the listing's seller, or an admin (two-step verified, like the admin panel).
  if (auction.seller_id !== user.id && (await getCurrentAdminId()) !== user.id) {
    return Response.json({ error: "Only the seller or an admin can reset this auction." }, { status: 403 });
  }
  const result = await resetAuctionForTesting(admin, { ...parsed.data, minutes: parsed.data.minutes, actorId: user.id });
  return result.ok ? Response.json(result) : Response.json({ error: result.error }, { status: result.status });
}
