import "server-only";
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import { stripe } from "./stripe";

/** When Stripe's authorisation on this hold lapses. A conservative guess (6 days) when Stripe doesn't say. */
export async function captureBeforeOf(pi: Stripe.PaymentIntent): Promise<string> {
  try {
    const charge =
      typeof pi.latest_charge === "string" ? await stripe.charges.retrieve(pi.latest_charge) : (pi.latest_charge ?? null);
    const at = charge?.payment_method_details?.card?.capture_before;
    if (typeof at === "number" && at > 0) return new Date(at * 1000).toISOString();
  } catch {
    // fall through to the guess
  }
  return new Date(Date.now() + 6 * 86_400_000).toISOString();
}

/** Cancels the hold a newer one replaced. Clears the marker once Stripe has it cancelled (or it already was). */
export async function cancelStaleHold(admin: SupabaseClient, holdId: string, stalePaymentIntentId: string): Promise<void> {
  try {
    await stripe.paymentIntents.cancel(stalePaymentIntentId, { cancellation_reason: "abandoned" });
  } catch (e) {
    if ((e as { code?: string }).code !== "payment_intent_unexpected_state") {
      console.error("hold: couldn't cancel the replaced hold", stalePaymentIntentId, e);
      return; // kept in stale_payment_intent_id: the renewal job tries again
    }
  }
  await admin.from("bid_holds").update({ stale_payment_intent_id: null }).eq("id", holdId).eq("stale_payment_intent_id", stalePaymentIntentId);
}

/**
 * Records a successful manual-capture authorization and marks the user as a verified bidder.
 * Idempotent: called from both the confirm route and the webhook. Handles both a first hold
 * and a replacement for a bigger or renewed one (the row switches to the new PaymentIntent and
 * the old one is cancelled straight away).
 */
export async function markHoldAuthorized(admin: SupabaseClient, pi: Stripe.PaymentIntent): Promise<boolean> {
  if (pi.metadata.kind !== "bid_hold" || pi.status !== "requires_capture") return false;
  // Holds created before 0044 carry no hold_eur: they were always EUR 500.
  const need = Number(pi.metadata.hold_eur ?? 500);
  if (!(need > 0) || pi.amount_capturable < need * 100 || pi.currency !== "eur") return false;
  // What Stripe really authorised.
  const holdEur = Math.floor(pi.amount_capturable / 100);

  const userId = pi.metadata.user_id;
  if (!userId) return false;
  const captureBefore = await captureBeforeOf(pi);

  const { data: own, error: ownError } = await admin
    .from("bid_holds")
    .select("id")
    .eq("stripe_payment_intent_id", pi.id)
    .maybeSingle<{ id: string }>();
  if (ownError) throw ownError;

  if (own) {
    const { error } = await admin
      .from("bid_holds")
      .update({ status: "authorized", amount: holdEur, capture_before: captureBefore, reauth_failed_at: null, reauth_notified_at: null })
      .eq("id", own.id)
      .in("status", ["pending", "authorized"]);
    if (error) throw error;
  } else {
    // A replacement: the row still points at the old PaymentIntent and lists this one as pending.
    const { data: row, error: rowError } = await admin
      .from("bid_holds")
      .select("id, stripe_payment_intent_id")
      .eq("pending_payment_intent_id", pi.id)
      .eq("user_id", userId)
      .in("status", ["pending", "authorized"])
      .maybeSingle<{ id: string; stripe_payment_intent_id: string }>();
    if (rowError) throw rowError;
    if (!row) return false;
    const { error } = await admin
      .from("bid_holds")
      .update({
        stripe_payment_intent_id: pi.id,
        stale_payment_intent_id: row.stripe_payment_intent_id,
        amount: holdEur,
        status: "authorized",
        capture_before: captureBefore,
        pending_payment_intent_id: null,
        pending_amount: null,
        reauth_failed_at: null,
        reauth_notified_at: null,
      })
      .eq("id", row.id);
    if (error) throw error;
    await cancelStaleHold(admin, row.id, row.stripe_payment_intent_id);
  }

  const { error: profileError } = await admin.from("profiles").update({ is_verified_bidder: true }).eq("id", userId);
  if (profileError) throw profileError;
  return true;
}

/** Points a hold row at a replacement PaymentIntent and, if it is already authorised, switches to it. */
export async function adoptReplacementHold(admin: SupabaseClient, holdId: string, pi: Stripe.PaymentIntent, holdEur: number): Promise<boolean> {
  const { error } = await admin
    .from("bid_holds")
    .update({ pending_payment_intent_id: pi.id, pending_amount: holdEur })
    .eq("id", holdId);
  if (error) throw error;
  return markHoldAuthorized(admin, pi);
}

export type NewHoldResult =
  | { kind: "authorized"; pi: Stripe.PaymentIntent }
  | { kind: "needs_action"; pi: Stripe.PaymentIntent | null }
  | { kind: "declined"; message: string };

/**
 * A new manual-capture hold on the saved card, confirmed off-session (no one at the screen).
 * "needs_action": the bank wants the member to confirm; "declined": the card was refused.
 */
export async function placeHoldOnSavedCard(input: {
  customer: string;
  paymentMethod: string;
  userId: string;
  auctionId: string;
  title: string;
  holdEur: number;
  idempotencyKey: string;
}): Promise<NewHoldResult> {
  try {
    const pi = await stripe.paymentIntents.create(
      {
        amount: input.holdEur * 100,
        currency: "eur",
        capture_method: "manual",
        customer: input.customer,
        payment_method: input.paymentMethod,
        payment_method_types: ["card"],
        off_session: true,
        confirm: true,
        description: `Bidding security hold: ${input.title}`,
        statement_descriptor_suffix: "BID HOLD",
        metadata: { kind: "bid_hold", auction_id: input.auctionId, user_id: input.userId, hold_eur: String(input.holdEur) },
        expand: ["latest_charge"],
      },
      { idempotencyKey: input.idempotencyKey },
    );
    if (pi.status === "requires_capture") return { kind: "authorized", pi };
    return { kind: "needs_action", pi };
  } catch (e) {
    const err = e as { type?: string; code?: string; message?: string; raw?: { payment_intent?: Stripe.PaymentIntent } };
    if (err.type === "StripeCardError") {
      if (err.code === "authentication_required") return { kind: "needs_action", pi: err.raw?.payment_intent ?? null };
      return { kind: "declined", message: err.message ?? "Your card was declined." };
    }
    throw e;
  }
}

/** The parts of a Stripe error worth logging and showing: its code, type, decline code and message. */
export function stripeErrorInfo(e: unknown): { code: string | null; type: string | null; declineCode: string | null; message: string } {
  const err = e as { code?: unknown; type?: unknown; decline_code?: unknown; message?: unknown } | null;
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  return {
    code: str(err?.code),
    type: str(err?.type),
    declineCode: str(err?.decline_code),
    message: str(err?.message) ?? "Unknown error.",
  };
}

/** Logs the underlying Stripe error (code and message) on the server. */
export function logStripeError(context: string, e: unknown, extra: Record<string, unknown> = {}): void {
  const info = stripeErrorInfo(e);
  console.error(`${context}: Stripe error`, JSON.stringify({ ...info, ...extra }));
}

export function jsonError(message: string, status: number): Response {
  return Response.json({ error: message }, { status });
}

/**
 * Cancels one Stripe hold and marks it released. Returns false if Stripe refused,
 * so the caller can retry later. An already-cancelled or expired hold counts as released.
 */
export async function releaseHold(
  admin: SupabaseClient,
  hold: { id: string; stripe_payment_intent_id: string },
): Promise<boolean> {
  try {
    await stripe.paymentIntents.cancel(hold.stripe_payment_intent_id, { cancellation_reason: "abandoned" });
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code !== "payment_intent_unexpected_state") return false;
  }
  const { error } = await admin.from("bid_holds").update({ status: "released" }).eq("id", hold.id);
  return !error;
}

/** Releases every open hold on one auction (used when an admin withdraws it). */
export async function releaseAuctionHolds(
  admin: SupabaseClient,
  auctionId: string,
): Promise<{ released: number; failed: number }> {
  const { data, error } = await admin
    .from("bid_holds")
    .select("id, stripe_payment_intent_id")
    .eq("auction_id", auctionId)
    .in("status", ["pending", "authorized"])
    .returns<{ id: string; stripe_payment_intent_id: string }[]>();
  if (error) return { released: 0, failed: -1 };
  let released = 0;
  let failed = 0;
  for (const hold of data ?? []) {
    if (await releaseHold(admin, hold)) released += 1;
    else failed += 1;
  }
  return { released, failed };
}
