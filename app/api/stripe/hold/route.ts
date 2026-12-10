import { z } from "zod";
import type Stripe from "stripe";
import { getAdminSupabase, getServerSupabase } from "@/lib/supabase/server";
import { stripe } from "@/lib/stripe";
import { isFeeBlocked } from "@/lib/cancellation";
import { getBidderStatus, unmetRequirement } from "@/lib/bidder";
import { bidErrorMessage } from "@/lib/errors";
import { adoptReplacementHold, jsonError, markHoldAuthorized, placeHoldOnSavedCard } from "@/lib/holds";
import { buyersPremium, holdForBid } from "@/lib/pricing";
import type { HoldResponse } from "@/lib/types";

export const runtime = "nodejs";

const Body = z.object({ auctionId: z.string().uuid(), bidAmount: z.number().int().min(1).max(10_000_000) });
const RESUMABLE = new Set(["requires_payment_method", "requires_confirmation", "requires_action"]);

type HoldRow = {
  id: string;
  status: "pending" | "authorized";
  stripe_payment_intent_id: string;
  amount: number;
  pending_payment_intent_id: string | null;
  pending_amount: number | null;
  reauth_failed_at: string | null;
};

type Admin = ReturnType<typeof getAdminSupabase>;

/**
 * Makes sure the member has a card hold that covers the buyer fee on the bid they are about to
 * place (Bidding Terms section 4): the fee plus a 20% buffer, at most EUR 3,500.
 * - No hold yet: a manual-capture PaymentIntent for that amount (the client confirms it).
 * - A hold that already covers the bid: nothing to do.
 * - A hold that is too small: increased with Stripe's incremental authorisation where the card
 *   supports it, otherwise replaced by a new hold on the saved card (the old one is cancelled
 *   only after the new one is authorised). If the bank wants the member to confirm, the client
 *   gets a PaymentIntent to confirm with the Payment Element.
 * - A hold whose renewal failed: a new card hold, confirmed by the member, replaces it.
 */
export async function POST(req: Request): Promise<Response> {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Missing or invalid auction or bid amount.", 400);
  const { auctionId, bidAmount } = parsed.data;
  const required = buyersPremium(bidAmount);
  const target = holdForBid(bidAmount);

  const supabase = getServerSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return jsonError("Sign in to place a bid.", 401);

  // Complete profile and current bidding terms come first: never touch Stripe for
  // someone who can't bid. Same check as the bids trigger (bidder_status(), 0008).
  // If the check itself fails, stay closed rather than create a hold.
  const status = await getBidderStatus(supabase);
  if (!status) return jsonError("Bidding isn't available right now. Try again in a minute.", 503);
  const unmet = unmetRequirement(status);
  if (unmet) return Response.json({ error: bidErrorMessage(unmet), code: unmet }, { status: 403 });

  const admin = getAdminSupabase();
  // An overdue seller cancellation fee blocks bidding (Terms 5.6); the bids trigger says the same.
  if (await isFeeBlocked(admin, user.id)) return Response.json({ error: bidErrorMessage("FEE_BLOCKED"), code: "FEE_BLOCKED" }, { status: 403 });

  const { data: auction } = await admin
    .from("auctions").select("id,title,status,seller_id,is_demo").eq("id", auctionId).maybeSingle<{
      id: string; title: string; status: string; seller_id: string; is_demo: boolean;
    }>();
  if (!auction) return jsonError("This auction no longer exists.", 404);
  // Never ask a real card for a hold on a demo listing.
  if (auction.is_demo) return jsonError("This is a demo listing. Bidding is turned off.", 409);
  if (auction.seller_id === user.id) return jsonError("You can't bid on your own car.", 403);
  if (!["live", "upcoming"].includes(auction.status)) return jsonError("Bidding has closed on this car.", 409);

  const { data: existing } = await admin
    .from("bid_holds")
    .select("id,status,stripe_payment_intent_id,amount,pending_payment_intent_id,pending_amount,reauth_failed_at")
    .eq("auction_id", auctionId).eq("user_id", user.id)
    .in("status", ["pending", "authorized"])
    .maybeSingle<HoldRow>();

  const authorized = (amountEur: number, increased = false) =>
    Response.json({ status: "authorized", amountEur, ...(increased ? { increased: true } : {}) } satisfies HoldResponse);
  const needsCard = (pi: Stripe.PaymentIntent, amountEur: number) =>
    Response.json({
      status: "requires_payment", clientSecret: pi.client_secret ?? undefined, paymentIntentId: pi.id, amountEur,
    } satisfies HoldResponse);

  // 1. A hold that already covers this bid.
  if (existing?.status === "authorized" && existing.amount >= required && !existing.reauth_failed_at) {
    return authorized(existing.amount);
  }

  // 2. A first hold that was started but not finished.
  if (existing?.status === "pending") {
    const pi = await stripe.paymentIntents.retrieve(existing.stripe_payment_intent_id);
    if (pi.status === "requires_capture" && (await markHoldAuthorized(admin, pi))) {
      return existing.amount >= required ? authorized(existing.amount) : upgrade(admin, user, auction, { ...existing, status: "authorized" }, required, target, bidAmount);
    }
    if (RESUMABLE.has(pi.status) && pi.client_secret && existing.amount >= required) return needsCard(pi, existing.amount);
    await stripe.paymentIntents.cancel(pi.id).catch(() => undefined);
    await admin.from("bid_holds").update({ status: "failed" }).eq("id", existing.id);
    return createFirstHold(admin, user, auction, target, bidAmount);
  }

  // 3. A bigger or renewed hold for a member who already has one.
  if (existing?.status === "authorized") return upgrade(admin, user, auction, existing, required, target, bidAmount);

  // 4. No hold yet.
  return createFirstHold(admin, user, auction, target, bidAmount);

  // --- helpers -------------------------------------------------------------------------------

  async function customerOf(u: { id: string; email?: string | null }): Promise<string> {
    const { data: profile } = await admin
      .from("profiles").select("stripe_customer_id,full_name").eq("id", u.id)
      .single<{ stripe_customer_id: string | null; full_name: string | null }>();
    let customerId = profile?.stripe_customer_id ?? null;
    if (!customerId) {
      const customer = await stripe.customers.create(
        { email: u.email ?? undefined, name: profile?.full_name ?? undefined, metadata: { supabase_user_id: u.id } },
        { idempotencyKey: `customer:${u.id}` },
      );
      customerId = customer.id;
      await admin.from("profiles").update({ stripe_customer_id: customerId }).eq("id", u.id);
    }
    return customerId;
  }

  /** A manual-capture PaymentIntent (authorization only, no charge) the member confirms in the browser. */
  async function elementsHold(
    u: { id: string; email?: string | null }, a: { id: string; title: string }, holdEur: number, bid: number,
  ): Promise<Stripe.PaymentIntent> {
    return stripe.paymentIntents.create({
      amount: holdEur * 100,
      currency: "eur",
      capture_method: "manual",
      customer: await customerOf(u),
      payment_method_types: ["card"],
      // The card is kept so a bigger or renewed hold, and the buyer fee if the member wins, can use it.
      setup_future_usage: "off_session",
      payment_method_options: { card: { request_incremental_authorization: "if_available" } },
      description: `Bidding security hold: ${a.title}`,
      statement_descriptor_suffix: "BID HOLD",
      metadata: { kind: "bid_hold", auction_id: a.id, user_id: u.id, hold_eur: String(holdEur), bid_amount: String(bid) },
    });
  }

  async function createFirstHold(
    _admin: Admin, u: { id: string; email?: string | null }, a: { id: string; title: string }, holdEur: number, bid: number,
  ): Promise<Response> {
    const pi = await elementsHold(u, a, holdEur, bid);
    const { error: insertError } = await admin.from("bid_holds").insert({
      auction_id: a.id,
      user_id: u.id,
      stripe_payment_intent_id: pi.id,
      amount: holdEur,
      status: "pending",
    });
    if (insertError) {
      // Unique index hit: a parallel request created the hold first. Drop ours.
      await stripe.paymentIntents.cancel(pi.id).catch(() => undefined);
      if (insertError.code === "23505") return jsonError("A card check is already in progress. Try again.", 409);
      return jsonError("The card check couldn't start. Try again.", 500);
    }
    return needsCard(pi, holdEur);
  }

  async function upgrade(
    _admin: Admin,
    u: { id: string; email?: string | null },
    a: { id: string; title: string },
    row: HoldRow,
    req: number,
    holdEur: number,
    bid: number,
  ): Promise<Response> {
    // A replacement that was started earlier: finish it, or carry on with it.
    if (row.pending_payment_intent_id) {
      const pending = await stripe.paymentIntents.retrieve(row.pending_payment_intent_id);
      if (pending.status === "requires_capture" && (await markHoldAuthorized(admin, pending))) {
        const { data: now } = await admin.from("bid_holds").select("amount").eq("id", row.id).maybeSingle<{ amount: number }>();
        if ((now?.amount ?? 0) >= req) return authorized(now!.amount, true);
      } else if (RESUMABLE.has(pending.status) && pending.client_secret && (row.pending_amount ?? 0) >= req) {
        return needsCard(pending, row.pending_amount!);
      }
      await stripe.paymentIntents.cancel(pending.id).catch(() => undefined);
      await admin.from("bid_holds").update({ pending_payment_intent_id: null, pending_amount: null }).eq("id", row.id);
    }

    const old = await stripe.paymentIntents.retrieve(row.stripe_payment_intent_id, { expand: ["latest_charge"] });
    const renewal = Boolean(row.reauth_failed_at);

    // Same PaymentIntent, bigger amount: only when the card supports it, and not for a renewal.
    if (!renewal && old.status === "requires_capture") {
      const charge = typeof old.latest_charge === "object" ? old.latest_charge : null;
      const incremental = charge?.payment_method_details?.card?.incremental_authorization?.status === "available";
      if (incremental) {
        try {
          const raised = await stripe.paymentIntents.incrementAuthorization(
            old.id,
            { amount: holdEur * 100, metadata: { hold_eur: String(holdEur) } },
            { idempotencyKey: `hold-incr:${row.id}:${holdEur}:${old.id}` },
          );
          if (raised.status === "requires_capture" && raised.amount_capturable >= holdEur * 100) {
            await admin.from("bid_holds").update({ amount: holdEur }).eq("id", row.id);
            return authorized(holdEur, true);
          }
        } catch (e) {
          console.warn("hold: incremental authorisation refused, using a new hold", old.id, (e as Error).message);
        }
      }
    }

    // A new hold on the saved card; the old one is cancelled once this one is authorised.
    const paymentMethod = typeof old.payment_method === "string" ? old.payment_method : (old.payment_method?.id ?? null);
    const customer = await customerOf(u);
    if (!renewal && paymentMethod) {
      const placed = await placeHoldOnSavedCard({
        customer, paymentMethod, userId: u.id, auctionId: a.id, title: a.title, holdEur,
        idempotencyKey: `hold-up:${row.id}:${holdEur}:${old.id}`,
      });
      if (placed.kind === "authorized" && (await adoptReplacementHold(admin, row.id, placed.pi, holdEur))) {
        return authorized(holdEur, true);
      }
      if (placed.kind !== "authorized" && placed.kind !== "declined" && placed.pi?.id) {
        await stripe.paymentIntents.cancel(placed.pi.id).catch(() => undefined);
      }
    }

    // The bank wants the member to confirm, the card was refused, or the renewal failed: the member
    // confirms a new hold in the browser (the same or another card). Nothing changes until it works.
    const pi = await elementsHold(u, a, holdEur, bid);
    const { error } = await admin
      .from("bid_holds")
      .update({ pending_payment_intent_id: pi.id, pending_amount: holdEur })
      .eq("id", row.id);
    if (error) {
      await stripe.paymentIntents.cancel(pi.id).catch(() => undefined);
      return jsonError("The card check couldn't start. Try again.", 500);
    }
    return needsCard(pi, holdEur);
  }
}
