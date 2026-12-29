import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { releaseAuctionHolds } from "@/lib/holds";
import { stripe } from "@/lib/stripe";
import { testResetAllowed } from "@/lib/test-reset-guard";

type Admin = SupabaseClient;

const CANCELABLE = new Set(["requires_payment_method", "requires_confirmation", "requires_action", "requires_capture", "processing"]);

/** Cancels a TEST PaymentIntent that is still open. Returns whether anything was cancelled; never throws. */
async function cancelIfOpen(id: string | null): Promise<boolean> {
  if (!id) return false;
  try {
    const pi = await stripe.paymentIntents.retrieve(id);
    if (!CANCELABLE.has(pi.status)) return false;
    await stripe.paymentIntents.cancel(id);
    return true;
  } catch (e) {
    console.error("test reset: couldn't cancel", id, e instanceof Error ? e.message : e);
    return false;
  }
}

export type ResetResult = { ok: true; endsAt: string; message: string; cancelled: number } | { ok: false; error: string; status: number };

/**
 * Staging only: wipes one auction's bids, holds, payments, offers, seat purchases, documents and notifications and
 * starts it again as live for `minutes` minutes. The caller has already checked who is asking; this checks the site.
 */
export async function resetAuctionForTesting(admin: Admin, args: { auctionId: string; minutes: number; actorId: string }): Promise<ResetResult> {
  if (!testResetAllowed(process.env.NEXT_PUBLIC_APP_ENV, process.env.STRIPE_SECRET_KEY)) {
    return { ok: false, status: 403, error: "Reset for testing is only available on the staging site." };
  }
  const { data: auction } = await admin.from("auctions").select("id, status, title").eq("id", args.auctionId).maybeSingle<{ id: string; status: string; title: string }>();
  if (!auction) return { ok: false, status: 404, error: "This auction no longer exists." };
  if (auction.status === "draft") return { ok: false, status: 409, error: "A draft hasn't been approved yet; there is nothing to reset." };

  // Stripe test holds and open payments first (their ids are read from the rows the reset deletes).
  let cancelled = (await releaseAuctionHolds(admin, args.auctionId)).released;
  const [{ data: payments }, { data: seats }] = await Promise.all([
    admin.from("buyer_payments").select("hold_payment_intent_id, remainder_payment_intent_id").eq("auction_id", args.auctionId).returns<{ hold_payment_intent_id: string | null; remainder_payment_intent_id: string | null }[]>(),
    admin.from("premium_seat_purchases").select("payment_intent_id").eq("auction_id", args.auctionId).returns<{ payment_intent_id: string | null }[]>(),
  ]);
  const ids = new Set<string>();
  for (const p of payments ?? []) for (const id of [p.hold_payment_intent_id, p.remainder_payment_intent_id]) if (id) ids.add(id);
  for (const s of seats ?? []) if (s.payment_intent_id) ids.add(s.payment_intent_id);
  for (const id of Array.from(ids)) if (await cancelIfOpen(id)) cancelled += 1;

  const { data, error } = await admin.rpc("staging_reset_auction", { p_auction: args.auctionId, p_minutes: args.minutes });
  if (error || !data) {
    console.error("test reset failed", args.auctionId, error);
    return { ok: false, status: 500, error: "The reset failed. Nothing was changed in the database." };
  }
  const endsAt = String(data);
  await admin.from("admin_actions").insert({
    admin_id: args.actorId,
    auction_id: args.auctionId,
    action: "test.reset",
    details: { from_status: auction.status, minutes: args.minutes, ends_at: endsAt, stripe_cancelled: cancelled },
  });
  return { ok: true, endsAt, cancelled, message: "Reset done." };
}
