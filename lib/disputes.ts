import "server-only";
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import { stripe } from "@/lib/stripe";

/** Stripe dispute statuses that mean it is finished. */
const CLOSED = new Set(["won", "lost", "warning_closed", "prevented"]);

/**
 * Keeps one row per Stripe dispute (chargeback) in payment_disputes (migration 0052), with the auction it is
 * about (from the payment's metadata). An open dispute stops the report purge for that auction until it is closed.
 */
export async function recordDispute(admin: SupabaseClient, dispute: Stripe.Dispute): Promise<void> {
  const piId = typeof dispute.payment_intent === "string" ? dispute.payment_intent : (dispute.payment_intent?.id ?? null);
  const chargeId = typeof dispute.charge === "string" ? dispute.charge : (dispute.charge?.id ?? null);
  let auctionId: string | null = null;
  if (piId) {
    const pi = await stripe.paymentIntents.retrieve(piId);
    const candidate = pi.metadata?.auction_id ?? "";
    auctionId = /^[0-9a-f-]{36}$/i.test(candidate) ? candidate : null;
  }
  const open = !CLOSED.has(dispute.status);
  const now = new Date().toISOString();
  const { error } = await admin.from("payment_disputes").upsert(
    {
      id: dispute.id,
      ...(auctionId ? { auction_id: auctionId } : {}),
      payment_intent_id: piId,
      charge_id: chargeId,
      status: dispute.status,
      is_open: open,
      updated_at: now,
      closed_at: open ? null : now,
    },
    { onConflict: "id" },
  );
  if (error) throw new Error(error.message);
}
