import { z } from "@/lib/zod";
import { jsonError } from "@/lib/holds";
import { finishSeatPayment } from "@/lib/premium-seat";
import { stripe } from "@/lib/stripe";
import { getAdminSupabase, getServerSupabase } from "@/lib/supabase/server";

export const runtime = "nodejs";

const Body = z.object({ paymentIntentId: z.string().regex(/^pi_[A-Za-z0-9_]+$/) });

/** After the seller paid on the site. Never trusts the browser: re-reads the PaymentIntent from Stripe. */
export async function POST(req: Request): Promise<Response> {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Invalid payment reference.", 400);
  const { data: { user } } = await getServerSupabase().auth.getUser();
  if (!user) return jsonError("Sign in to continue.", 401);
  const admin = getAdminSupabase();
  const pi = await stripe.paymentIntents.retrieve(parsed.data.paymentIntentId).catch(() => null);
  if (!pi || pi.metadata?.kind !== "premium_seat") return jsonError("We couldn't find this payment.", 404);
  // Whose payment it is comes from Stripe's own metadata, not from our table: the purchase row may be missing,
  // and a charged card must still end in a seat or a refund.
  const { data: purchase } = await admin
    .from("premium_seat_purchases")
    .select("seller_id")
    .eq("payment_intent_id", pi.id)
    .maybeSingle<{ seller_id: string }>();
  if ((purchase?.seller_id ?? pi.metadata.user_id) !== user.id) return jsonError("This payment belongs to another account.", 403);
  if (pi.status !== "succeeded") {
    return jsonError(pi.status === "processing" ? "Your payment is still being processed. Reload this page in a moment." : "Your card was declined. Try another card.", 409);
  }
  const status = await finishSeatPayment(admin, pi);
  // A refunded seat says how much, so the seller is told exactly what went back to the card.
  return status
    ? Response.json(status === "refunded" ? { status, amountEur: (pi.amount_received || pi.amount) / 100 } : { status })
    : jsonError("Your payment went through, but we couldn't finish featuring this car yet. Reload this page in a moment.", 422);
}
