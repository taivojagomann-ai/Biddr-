import { getAdminSupabase } from "@/lib/supabase/server";
import { cronUnauthorized } from "@/lib/cron-auth";
import { stripe } from "@/lib/stripe";
import { adoptReplacementHold, cancelStaleHold, placeHoldOnSavedCard } from "@/lib/holds";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Renew a hold when its authorisation lapses within a day. */
const RENEW_WITHIN_MS = 24 * 3600 * 1000;
/** The auction may still be extended by last-minute bids: renew if the hold lapses before the end plus this. */
const END_MARGIN_MS = 6 * 3600 * 1000;

type Row = {
  id: string;
  user_id: string;
  auction_id: string;
  stripe_payment_intent_id: string;
  amount: number;
  capture_before: string | null;
  auction: { title: string; status: string; ends_at: string | null; is_demo: boolean };
};

/**
 * pg_cron job (every 15 minutes, 0044). Card authorisations last about 7 days, and an auction can
 * run that long. For every open hold that would lapse before its auction ends, this places a new
 * hold of the same size on the saved card and cancels the old one once the new one is in place.
 * If the bank refuses, the member keeps their bids but can't bid again until they add a card
 * (reauth_failed_at; the bids trigger says HOLD_RENEWAL_NEEDED), and is told once.
 * Also retries cancelling holds that a newer hold replaced.
 */
export async function GET(req: Request): Promise<Response> {
  const denied = cronUnauthorized(req, "/api/stripe/reauthorize");
  if (denied) return denied;
  const admin = getAdminSupabase();
  const now = Date.now();
  let renewed = 0;
  let failed = 0;

  const { data, error } = await admin
    .from("bid_holds")
    .select("id,user_id,auction_id,stripe_payment_intent_id,amount,capture_before,auction:auctions!inner(title,status,ends_at,is_demo)")
    .eq("status", "authorized")
    .is("reauth_failed_at", null)
    .not("capture_before", "is", null)
    .in("auction.status", ["live", "upcoming"])
    .lt("capture_before", new Date(now + RENEW_WITHIN_MS).toISOString())
    .order("capture_before", { ascending: true })
    .limit(200)
    .returns<Row[]>();
  if (error) return Response.json({ error: error.message }, { status: 500 });

  for (const row of data ?? []) {
    if (row.auction.is_demo || !row.auction.ends_at) continue;
    // Only holds that would lapse before the auction is over.
    if (Date.parse(row.capture_before!) >= Date.parse(row.auction.ends_at) + END_MARGIN_MS) continue;
    try {
      const old = await stripe.paymentIntents.retrieve(row.stripe_payment_intent_id);
      const paymentMethod = typeof old.payment_method === "string" ? old.payment_method : (old.payment_method?.id ?? null);
      const { data: profile } = await admin
        .from("profiles").select("stripe_customer_id").eq("id", row.user_id)
        .maybeSingle<{ stripe_customer_id: string | null }>();
      let ok = false;
      if (profile?.stripe_customer_id && paymentMethod) {
        const placed = await placeHoldOnSavedCard({
          customer: profile.stripe_customer_id,
          paymentMethod,
          userId: row.user_id,
          auctionId: row.auction_id,
          title: row.auction.title,
          holdEur: row.amount,
          idempotencyKey: `hold-renew:${row.id}:${old.id}`,
        });
        if (placed.kind === "authorized") ok = await adoptReplacementHold(admin, row.id, placed.pi, row.amount);
        else if (placed.kind === "needs_action" && placed.pi?.id) await stripe.paymentIntents.cancel(placed.pi.id).catch(() => undefined);
      }
      if (ok) {
        renewed += 1;
        continue;
      }
      failed += 1;
      const at = new Date().toISOString();
      await admin.from("bid_holds").update({ reauth_failed_at: at, reauth_notified_at: at }).eq("id", row.id);
      const { error: nError } = await admin.from("notifications").insert({
        user_id: row.user_id,
        type: "hold_renewal_needed",
        auction_id: row.auction_id,
        data: { title: row.auction.title, hold_eur: row.amount, lapses_at: row.capture_before },
      });
      if (nError) console.error("hold renewal notification failed", row.id, nError);
    } catch (e) {
      console.error("hold renewal failed", row.id, e);
    }
  }

  // Replaced holds that Stripe hasn't cancelled yet.
  const { data: stale } = await admin
    .from("bid_holds")
    .select("id,stale_payment_intent_id")
    .not("stale_payment_intent_id", "is", null)
    .limit(100)
    .returns<{ id: string; stale_payment_intent_id: string }[]>();
  for (const s of stale ?? []) await cancelStaleHold(admin, s.id, s.stale_payment_intent_id);

  return Response.json({ renewed, failed, staleChecked: stale?.length ?? 0 });
}
