import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";
import { COMPANY } from "@/lib/company";
import { partyContact } from "@/lib/contacts";
import { issueInvoiceRow, type InvoiceRow } from "@/lib/invoice/issue";
import { splitVat, vatRateFor } from "@/lib/invoice/vat";
import { getBusinessProfile } from "@/lib/business-profile";
import { vatCountry } from "@/lib/vies";
import { cardOf, storeAndNotify, type ReceiptCharge, type ReceiptDetails, type ReceiptRow } from "@/lib/receipts/issue";
import { SEAT_MESSAGES, SEAT_MIN_REMAINING_MS } from "@/lib/premium-seat-messages";
import { stripe } from "@/lib/stripe";

/**
 * Premium seats (DECISIONS.md points 9 and 11): an optional, paid place in the home page's
 * featured carousel for a scheduled or live auction, always labelled "Featured", lasting
 * until the auction ends. One-time Stripe PaymentIntent (automatic capture); an invoice
 * and a receipt like the buyer's premium (VAT of the car's country, included in the
 * price). At most N paid seats at once (admin setting). Refunded automatically when the
 * auction is withdrawn before it goes live or an admin removes the seat.
 */

type Admin = SupabaseClient;

export const SEAT_DEFAULTS = { priceEur: 29, limit: 5 } as const;
export const SEAT_DESCRIPTION = "Premium seat: featured on Biddr's home page, labelled \"Featured\", until the auction ends";
export const SEAT_REFUND_RULES =
  "If you withdraw the auction before it goes live, or Biddr removes the seat, you get your money back automatically. Once the auction has gone live there's no automatic refund.";

export interface SeatPurchase {
  id: string;
  auction_id: string;
  seller_id: string;
  amount_cents: number;
  status: "pending" | "paid" | "failed" | "refunded" | "canceled";
  payment_intent_id: string | null;
  paid_at: string | null;
  refunded_at: string | null;
  refund_id: string | null;
  refund_reason: string | null;
  /** Migration 0056: set when a paid seat no longer counts (its auction ended or was withdrawn, or it lapsed). */
  expired_at: string | null;
  created_at: string;
}

type SeatAuction = {
  id: string;
  title: string;
  status: string;
  seller_id: string;
  ends_at: string | null;
  starts_at: string | null;
  vin: string | null;
  location_country: string | null;
  premium_seat_until: string | null;
  premium_seat_source: string | null;
};
const AUCTION_COLUMNS = "id, title, status, seller_id, ends_at, starts_at, vin, location_country, premium_seat_until, premium_seat_source";

export async function seatSettings(admin: Admin): Promise<{ priceEur: number; limit: number }> {
  const { data } = await admin.from("site_settings").select("key, value").in("key", ["premium_seat_price_eur", "premium_seat_limit"]).returns<{ key: string; value: unknown }[]>();
  const get = (k: string, d: number) => {
    const v = Number((data ?? []).find((r) => r.key === k)?.value);
    return Number.isFinite(v) && v > 0 ? v : d;
  };
  return { priceEur: get("premium_seat_price_eur", SEAT_DEFAULTS.priceEur), limit: Math.floor(get("premium_seat_limit", SEAT_DEFAULTS.limit)) };
}

/** Paid seats taking a place now: on scheduled or live auctions that haven't ended. */
export async function activePaidSeats(admin: Admin): Promise<number> {
  const { count } = await admin
    .from("auctions")
    .select("id", { count: "exact", head: true })
    .eq("premium_seat_source", "paid")
    .gt("premium_seat_until", new Date().toISOString())
    .in("status", ["upcoming", "live"]);
  return count ?? 0;
}

/** Whether this seller can buy a seat for this auction now, and why not. */
export async function seatOffer(
  admin: Admin,
  sellerId: string,
  auctionId: string,
): Promise<{ state: "available" | "featured" | "full" | "not_eligible"; priceEur: number; until?: string | null; reason?: string }> {
  const settings = await seatSettings(admin);
  const { data: a } = await admin.from("auctions").select(AUCTION_COLUMNS).eq("id", auctionId).maybeSingle<SeatAuction>();
  if (!a || a.seller_id !== sellerId) return { state: "not_eligible", priceEur: settings.priceEur, reason: "This listing isn't yours." };
  if (a.premium_seat_until && Date.parse(a.premium_seat_until) > Date.now()) return { state: "featured", priceEur: settings.priceEur, until: a.premium_seat_until };
  if ((a.status !== "upcoming" && a.status !== "live") || !a.ends_at || Date.parse(a.ends_at) <= Date.now()) {
    return { state: "not_eligible", priceEur: settings.priceEur, reason: SEAT_MESSAGES.notAvailable };
  }
  // Checked before the places: a waitlist for a car that is about to end would be pointless.
  if (Date.parse(a.ends_at) - Date.now() < SEAT_MIN_REMAINING_MS) return { state: "not_eligible", priceEur: settings.priceEur, reason: SEAT_MESSAGES.endsTooSoon };
  if ((await activePaidSeats(admin)) >= settings.limit) return { state: "full", priceEur: settings.priceEur };
  return { state: "available", priceEur: settings.priceEur };
}

/** Starts (or resumes) the payment: a one-time PaymentIntent with automatic capture. */
export async function startSeatPayment(admin: Admin, sellerId: string, auctionId: string): Promise<{ clientSecret: string; amountEur: number } | { error: string; full?: boolean }> {
  const offer = await seatOffer(admin, sellerId, auctionId);
  if (offer.state === "full") return { error: SEAT_MESSAGES.full, full: true };
  if (offer.state === "featured") return { error: SEAT_MESSAGES.featured(offer.until ?? null) };
  if (offer.state !== "available") return { error: offer.reason ?? "This car can't be featured." };
  const amountCents = Math.round(offer.priceEur * 100);
  // An earlier paid seat that is over no longer counts (migration 0056), so a new one can be bought.
  await expireLapsedSeats(admin, auctionId);

  // A pending attempt for the same amount is resumed.
  const { data: pending } = await admin
    .from("premium_seat_purchases")
    .select("*")
    .eq("auction_id", auctionId)
    .eq("seller_id", sellerId)
    .eq("status", "pending")
    .eq("amount_cents", amountCents)
    .order("created_at", { ascending: false })
    .limit(1)
    .returns<SeatPurchase[]>();
  if (pending?.[0]?.payment_intent_id) {
    const pi = await stripe.paymentIntents.retrieve(pending[0].payment_intent_id);
    if (["requires_payment_method", "requires_confirmation", "requires_action"].includes(pi.status) && pi.client_secret) {
      return { clientSecret: pi.client_secret, amountEur: amountCents / 100 };
    }
  }

  const { data: purchase, error } = await admin
    .from("premium_seat_purchases")
    .insert({ auction_id: auctionId, seller_id: sellerId, amount_cents: amountCents })
    .select("*")
    .single<SeatPurchase>();
  if (error || !purchase) return { error: "The payment couldn't start. Try again." };
  const [{ data: profile }, { data: a }] = await Promise.all([
    admin.from("profiles").select("stripe_customer_id").eq("id", sellerId).maybeSingle<{ stripe_customer_id: string | null }>(),
    admin.from("auctions").select("title").eq("id", auctionId).maybeSingle<{ title: string }>(),
  ]);
  const pi = await stripe.paymentIntents.create(
    {
      amount: amountCents,
      currency: "eur",
      ...(profile?.stripe_customer_id ? { customer: profile.stripe_customer_id } : {}),
      payment_method_types: ["card"],
      description: `Premium seat: ${a?.title ?? "car"}`,
      statement_descriptor_suffix: "FEATURED",
      metadata: { kind: "premium_seat", auction_id: auctionId, user_id: sellerId, purchase_id: purchase.id },
    },
    { idempotencyKey: `premium-seat:${purchase.id}` },
  );
  await admin.from("premium_seat_purchases").update({ payment_intent_id: pi.id }).eq("id", purchase.id);
  if (!pi.client_secret) return { error: "The payment couldn't start. Try again." };
  return { clientSecret: pi.client_secret, amountEur: amountCents / 100 };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REASONS = {
  gone: "The auction couldn't be featured any more.",
  full: "All featured places were taken.",
  featured: "The car was already featured.",
  problem: "The seat couldn't be given because of a technical problem.",
  noRecord: "The purchase record was missing.",
  amount: "The amount paid didn't match the purchase.",
} as const;

/** Credit note and refund receipt for a refunded seat payment (each only if an invoice exists; both are idempotent). */
async function refundDocuments(admin: Admin, purchase: { id: string }, refund: { id: string; at: string }): Promise<void> {
  await ensureSeatCreditNote(admin, purchase.id);
  await ensureSeatRefundReceipt(admin, purchase.id, refund);
}

type Refunded = { id: string };

/** Refunds a premium-seat PaymentIntent in full, once: Stripe's idempotency key, and an "already refunded" answer counts as done. */
async function refundPaymentIntent(pi: Stripe.PaymentIntent, key: string): Promise<Refunded> {
  const amount = pi.amount_received || pi.amount;
  try {
    const refund = await stripe.refunds.create({ payment_intent: pi.id, amount }, { idempotencyKey: key });
    return { id: refund.id };
  } catch (e) {
    if ((e as { code?: string }).code === "charge_already_refunded") {
      const { data } = await stripe.refunds.list({ payment_intent: pi.id, limit: 1 });
      if (data[0]) return { id: data[0].id };
    }
    throw e;
  }
}

/** Logged in the admin log and told to every admin: a seat payment that was refunded on its own (or couldn't be). */
async function alertAdmins(
  admin: Admin,
  i: { pi: Stripe.PaymentIntent; amountCents: number; reason: string; auctionId: string | null; sellerId: string | null; purchaseId: string | null; refundId: string | null; failed?: string },
): Promise<void> {
  try {
    let auctionId = i.auctionId;
    if (auctionId) {
      const { data } = await admin.from("auctions").select("id").eq("id", auctionId).maybeSingle<{ id: string }>();
      if (!data) auctionId = null;
    }
    await admin.from("admin_actions").insert({
      admin_id: null,
      auction_id: auctionId,
      action: i.failed ? "premium_seat.auto_refund_failed" : "premium_seat.auto_refund",
      details: { payment_intent: i.pi.id, amount_cents: i.amountCents, reason: i.reason, seller_id: i.sellerId, purchase_id: i.purchaseId, refund_id: i.refundId, error: i.failed ?? null },
    });
    const { data: admins } = await admin.from("profiles").select("id").eq("role", "admin").returns<{ id: string }[]>();
    if (admins?.length) {
      await admin.from("notifications").insert(
        admins.map((a) => ({
          user_id: a.id,
          type: "premium_seat_problem",
          auction_id: auctionId,
          data: { payment_intent: i.pi.id, amount_cents: i.amountCents, reason: i.reason, failed: Boolean(i.failed) },
        })),
      );
    }
  } catch (e) {
    console.error("premium seat: couldn't alert the admins", i.pi.id, e);
  }
}

/**
 * A charged payment with no purchase row to finish (it was deleted, or the amount doesn't match): refund it from the
 * PaymentIntent alone. The invoice's credit note and the refund receipt follow if an invoice for it exists.
 */
async function refundWithoutPurchase(admin: Admin, pi: Stripe.PaymentIntent, reason: string, row: SeatPurchase | null): Promise<"refunded" | null> {
  const meta = pi.metadata ?? {};
  const purchaseId = row?.id ?? (UUID.test(meta.purchase_id ?? "") ? meta.purchase_id! : null);
  const base = { pi, amountCents: pi.amount_received || pi.amount, reason, auctionId: row?.auction_id ?? (UUID.test(meta.auction_id ?? "") ? meta.auction_id! : null), sellerId: row?.seller_id ?? (UUID.test(meta.user_id ?? "") ? meta.user_id! : null), purchaseId };
  let refund: Refunded;
  try {
    refund = await refundPaymentIntent(pi, `premium-seat-orphan-refund:${pi.id}`);
  } catch (e) {
    console.error("premium seat: refund failed", pi.id, e);
    await alertAdmins(admin, { ...base, refundId: null, failed: e instanceof Error ? e.message : String(e) });
    return null;
  }
  const at = new Date().toISOString();
  if (row) {
    await admin.from("premium_seat_purchases").update({ status: "refunded", refunded_at: at, refund_id: refund.id, refund_reason: reason, expired_at: at }).eq("id", row.id).in("status", ["pending", "failed", "canceled"]);
  }
  if (purchaseId) {
    try {
      await refundDocuments(admin, { id: purchaseId }, { id: refund.id, at });
    } catch (e) {
      console.error("premium seat: refund documents failed", pi.id, e);
    }
  }
  await alertAdmins(admin, { ...base, refundId: refund.id });
  return "refunded";
}

/**
 * The payment succeeded (the confirm route or Stripe's webhook; both re-read the PaymentIntent from
 * Stripe). Idempotent, and it never leaves a charged card without the seat or a refund: whatever is
 * wrong (no purchase row, the auction is over or was withdrawn, every place is taken, the car already
 * has a seat, a database error) the payment is refunded at once, once, with the credit note and the
 * refund receipt if there is an invoice. Returns what it came to; null only when Stripe refused the
 * refund (the admins are told, and the next settlement run tries again).
 */
export async function finishSeatPayment(admin: Admin, pi: Stripe.PaymentIntent): Promise<"paid" | "refunded" | null> {
  if (pi.status !== "succeeded") return null;
  try {
    return await finishPayment(admin, pi);
  } catch (e) {
    console.error("premium seat: finishing failed", pi.id, e);
    return rescueSeatPayment(admin, pi);
  }
}

async function purchaseByIntent(admin: Admin, pi: Stripe.PaymentIntent): Promise<SeatPurchase | null> {
  const { data } = await admin.from("premium_seat_purchases").select("*").eq("payment_intent_id", pi.id).maybeSingle<SeatPurchase>();
  return data ?? null;
}

/** An unexpected error after the payment: keep what was granted, otherwise refund. */
async function rescueSeatPayment(admin: Admin, pi: Stripe.PaymentIntent): Promise<"paid" | "refunded" | null> {
  try {
    const purchase = await purchaseByIntent(admin, pi);
    if (purchase?.status === "refunded") return "refunded";
    if (purchase?.status === "paid" && !purchase.expired_at) {
      const { data: a } = await admin.from("auctions").select("premium_seat_until, premium_seat_source").eq("id", purchase.auction_id).maybeSingle<{ premium_seat_until: string | null; premium_seat_source: string | null }>();
      if (a?.premium_seat_source === "paid" && a.premium_seat_until && Date.parse(a.premium_seat_until) > Date.now()) return "paid";
    }
    if (purchase?.status === "paid") {
      const r = await refundSeat(admin, purchase.id, { reason: REASONS.problem, by: null, removeSeat: false });
      if ("ok" in r) {
        await alertAdmins(admin, { pi, amountCents: purchase.amount_cents, reason: REASONS.problem, auctionId: purchase.auction_id, sellerId: purchase.seller_id, purchaseId: purchase.id, refundId: purchase.refund_id });
        return "refunded";
      }
      await alertAdmins(admin, { pi, amountCents: purchase.amount_cents, reason: REASONS.problem, auctionId: purchase.auction_id, sellerId: purchase.seller_id, purchaseId: purchase.id, refundId: null, failed: r.error });
      return null;
    }
    return await refundWithoutPurchase(admin, pi, REASONS.problem, purchase);
  } catch (e) {
    console.error("premium seat: rescue failed", pi.id, e);
    await alertAdmins(admin, { pi, amountCents: pi.amount, reason: REASONS.problem, auctionId: null, sellerId: null, purchaseId: null, refundId: null, failed: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

/** Marks paid seats that no longer count as expired, so the car can get a new seat (migration 0056). */
async function expireLapsedSeats(admin: Admin, auctionId: string): Promise<void> {
  const { data: a } = await admin.from("auctions").select("status, premium_seat_until, premium_seat_source").eq("id", auctionId).maybeSingle<{ status: string; premium_seat_until: string | null; premium_seat_source: string | null }>();
  const active = a && a.premium_seat_source === "paid" && a.premium_seat_until && Date.parse(a.premium_seat_until) > Date.now() && (a.status === "upcoming" || a.status === "live");
  if (active) return;
  await admin.from("premium_seat_purchases").update({ expired_at: new Date().toISOString() }).eq("auction_id", auctionId).eq("status", "paid").is("expired_at", null);
}

async function finishPayment(admin: Admin, pi: Stripe.PaymentIntent): Promise<"paid" | "refunded" | null> {
  let purchase = await purchaseByIntent(admin, pi);
  // The row is missing (someone deleted it): the payment can't be matched to a purchase, so it is refunded.
  if (!purchase) return refundWithoutPurchase(admin, pi, REASONS.noRecord, null);
  if (purchase.status === "paid" || purchase.status === "refunded") return purchase.status;
  if (pi.amount !== purchase.amount_cents) return refundWithoutPurchase(admin, pi, REASONS.amount, purchase);

  await expireLapsedSeats(admin, purchase.auction_id);
  const { data: a } = await admin.from("auctions").select(AUCTION_COLUMNS).eq("id", purchase.auction_id).maybeSingle<SeatAuction>();
  const { limit } = await seatSettings(admin);
  const usable = Boolean(a && (a.status === "upcoming" || a.status === "live") && a.ends_at && Date.parse(a.ends_at) > Date.now());
  const alreadyFeatured = Boolean(a?.premium_seat_until && Date.parse(a.premium_seat_until) > Date.now());
  const room = (await activePaidSeats(admin)) < limit;
  let reason: string | null = !usable ? REASONS.gone : alreadyFeatured ? REASONS.featured : !room ? REASONS.full : null;

  // Claim it: paid and active when the seat can be given, paid and already expired when it can't (so a second
  // active paid seat can never block the claim, and the unique index only ever counts real seats).
  const claim = (expired: boolean) =>
    admin
      .from("premium_seat_purchases")
      .update({ status: "paid", paid_at: new Date().toISOString(), expired_at: expired ? new Date().toISOString() : null })
      .eq("id", purchase!.id)
      .in("status", ["pending", "failed", "canceled"])
      .select("id");
  let { data: claimed, error } = await claim(reason !== null);
  if (error?.code === "23505" && reason === null) {
    // Another paid seat for this car won the race.
    reason = REASONS.featured;
    ({ data: claimed, error } = await claim(true));
  }
  if (error) throw new Error(error.message);
  if (!claimed?.length) {
    // Another caller (the webhook, or the confirm route) finished it first: say what it came to.
    const now = await purchaseByIntent(admin, pi);
    return now?.status === "paid" || now?.status === "refunded" ? now.status : null;
  }
  purchase = { ...purchase, status: "paid" };

  if (reason === null) {
    // The seat first, so nothing after it can make the payment look unfinished.
    const { data: granted, error: grantError } = await admin
      .from("auctions")
      .update({ premium_seat_until: a!.ends_at, premium_seat_source: "paid" })
      .eq("id", a!.id)
      .or(`premium_seat_until.is.null,premium_seat_until.lte.${new Date().toISOString()}`)
      .select("id");
    if (grantError) throw new Error(grantError.message);
    if (!granted?.length) {
      // The car got a seat meanwhile (an admin's, or another payment): this one is refunded.
      await admin.from("premium_seat_purchases").update({ expired_at: new Date().toISOString() }).eq("id", purchase.id);
      reason = REASONS.featured;
    }
  }

  if (reason === null) {
    await admin.from("premium_seat_waitlist").delete().eq("auction_id", a!.id);
    try {
      await ensureSeatInvoice(admin, purchase.id);
      await ensureSeatReceipt(admin, purchase.id);
    } catch (e) {
      console.error("premium seat: documents failed (the next settlement run issues them)", purchase.id, e);
    }
    await admin.from("notifications").insert({
      user_id: purchase.seller_id,
      type: "premium_seat_paid",
      auction_id: purchase.auction_id,
      data: { amount_cents: purchase.amount_cents, until: a!.ends_at },
    });
    return "paid";
  }

  // The seat can't be given: invoice and receipt for the payment, then the refund with its credit note and receipt.
  try {
    await ensureSeatInvoice(admin, purchase.id);
    await ensureSeatReceipt(admin, purchase.id);
  } catch (e) {
    console.error("premium seat: documents failed", purchase.id, e);
  }
  const refunded = await refundSeat(admin, purchase.id, { reason, by: null, removeSeat: false });
  if ("ok" in refunded) {
    await alertAdmins(admin, { pi, amountCents: purchase.amount_cents, reason, auctionId: purchase.auction_id, sellerId: purchase.seller_id, purchaseId: purchase.id, refundId: null });
    return "refunded";
  }
  // Stripe refused the refund: the purchase stays "paid" (expired), the admins are told and the settlement run retries.
  await alertAdmins(admin, { pi, amountCents: purchase.amount_cents, reason, auctionId: purchase.auction_id, sellerId: purchase.seller_id, purchaseId: purchase.id, refundId: null, failed: refunded.error });
  return null;
}

/**
 * The settlement run's safety net (every 5 minutes): payments whose browser and webhook both never finished, and seat
 * payments that were charged but whose refund didn't go through. Returns how many it dealt with.
 */
export async function retrySeatPayments(admin: Admin): Promise<number> {
  const cutoff = new Date(Date.now() - 3 * 60_000).toISOString();
  let n = 0;
  // Started a while ago and never recorded: ask Stripe.
  const { data: pending } = await admin
    .from("premium_seat_purchases")
    .select("*")
    .in("status", ["pending", "failed"])
    .not("payment_intent_id", "is", null)
    .lt("created_at", cutoff)
    .gt("created_at", new Date(Date.now() - 3 * 24 * 3600_000).toISOString())
    .limit(25)
    .returns<SeatPurchase[]>();
  for (const p of pending ?? []) {
    const pi = await stripe.paymentIntents.retrieve(p.payment_intent_id!).catch(() => null);
    if (pi?.status === "succeeded" && (await finishSeatPayment(admin, pi))) n += 1;
  }
  // Paid but expired without a seat and not refunded (the refund failed): try again.
  const { data: stuck } = await admin
    .from("premium_seat_purchases")
    .select("*")
    .eq("status", "paid")
    .not("expired_at", "is", null)
    .is("refund_id", null)
    .not("refund_reason", "is", null)
    .limit(25)
    .returns<SeatPurchase[]>();
  for (const p of stuck ?? []) {
    const r = await refundSeat(admin, p.id, { reason: p.refund_reason ?? REASONS.problem, by: null, removeSeat: false });
    if ("ok" in r) n += 1;
  }
  return n;
}

export type SeatScanRow = { paymentIntent: string; amountCents: number; created: string; seller: string | null; auctionId: string | null; outcome: "ok" | "refunded_in_stripe" | "refunded" | "seated" | "refund_failed" | "found" };

/**
 * Admin tool (Admin → Premium seats): looks at every premium-seat payment Stripe took in the last 60 days and lists the
 * ones that ended with neither a seat nor a refund. With `fix`, each is finished the normal way (seat if it still can be
 * given, otherwise refunded once); without, they are only listed.
 */
export async function scanSeatPayments(admin: Admin, { fix }: { fix: boolean }): Promise<SeatScanRow[]> {
  const rows: SeatScanRow[] = [];
  const since = Math.floor(Date.now() / 1000) - 60 * 24 * 3600;
  let seen = 0;
  for await (const pi of stripe.paymentIntents.list({ created: { gte: since }, limit: 100, expand: ["data.latest_charge"] })) {
    if (++seen > 2000) break;
    if (pi.metadata?.kind !== "premium_seat" || pi.status !== "succeeded") continue;
    const charge = typeof pi.latest_charge === "object" ? pi.latest_charge : null;
    const base = { paymentIntent: pi.id, amountCents: pi.amount_received || pi.amount, created: new Date(pi.created * 1000).toISOString(), seller: pi.metadata.user_id ?? null, auctionId: pi.metadata.auction_id ?? null };
    if (charge?.refunded || (charge?.amount_refunded ?? 0) > 0) {
      // Refunded in Stripe already; make sure our row says so.
      const { data: p } = await admin.from("premium_seat_purchases").select("id, status").eq("payment_intent_id", pi.id).maybeSingle<{ id: string; status: string }>();
      if (p && p.status !== "refunded" && fix) {
        const at = new Date().toISOString();
        await admin.from("premium_seat_purchases").update({ status: "refunded", refunded_at: at, refund_reason: "Refunded in Stripe.", expired_at: at }).eq("id", p.id).in("status", ["pending", "failed", "paid"]);
        const auctionId = p.status === "paid" ? base.auctionId : null;
        if (auctionId) await admin.from("auctions").update({ premium_seat_until: null, premium_seat_source: null }).eq("id", auctionId).eq("premium_seat_source", "paid");
      }
      rows.push({ ...base, outcome: "refunded_in_stripe" });
      continue;
    }
    const { data: p } = await admin
      .from("premium_seat_purchases")
      .select("id, status, expired_at, refund_id, refund_reason")
      .eq("payment_intent_id", pi.id)
      .maybeSingle<{ id: string; status: string; expired_at: string | null; refund_id: string | null; refund_reason: string | null }>();
    // Fine: refunded, or paid and either still active or over after a seat that was given. Stuck: paid, expired because it
    // couldn't be given, and the refund didn't go through.
    const stuck = p?.status === "paid" && p.expired_at !== null && p.refund_id === null && p.refund_reason !== null;
    if (p?.status === "refunded" || (p?.status === "paid" && !stuck)) {
      rows.push({ ...base, outcome: "ok" });
      continue;
    }
    if (!fix) {
      rows.push({ ...base, outcome: "found" });
      continue;
    }
    const result = stuck ? ("ok" in (await refundSeat(admin, p!.id, { reason: p!.refund_reason ?? REASONS.problem, by: null, removeSeat: false })) ? "refunded" : null) : await finishSeatPayment(admin, pi);
    rows.push({ ...base, outcome: result === "refunded" ? "refunded" : result === "paid" ? "seated" : "refund_failed" });
  }
  return rows;
}

/** Refunds a paid seat in full (credit note and refund receipt) and, unless told not to, removes the seat. */
export async function refundSeat(
  admin: Admin,
  purchaseId: string,
  { reason, by, removeSeat = true }: { reason: string; by: string | null; removeSeat?: boolean },
): Promise<{ ok: true } | { error: string }> {
  const { data: purchase } = await admin.from("premium_seat_purchases").select("*").eq("id", purchaseId).maybeSingle<SeatPurchase>();
  if (!purchase) return { error: "This purchase no longer exists." };
  if (purchase.status === "refunded") return { ok: true };
  if (purchase.status !== "paid" || !purchase.payment_intent_id) return { error: "Only a paid seat can be refunded." };
  let refund: Refunded;
  try {
    const amount = purchase.amount_cents;
    try {
      refund = { id: (await stripe.refunds.create({ payment_intent: purchase.payment_intent_id, amount }, { idempotencyKey: `premium-seat-refund:${purchase.id}` })).id };
    } catch (e) {
      // Already refunded in Stripe (an earlier attempt got through, or it was done in the dashboard): that is the refund.
      if ((e as { code?: string }).code !== "charge_already_refunded") throw e;
      const { data } = await stripe.refunds.list({ payment_intent: purchase.payment_intent_id, limit: 1 });
      if (!data[0]) throw e;
      refund = { id: data[0].id };
    }
  } catch (e) {
    console.error("premium seat: refund failed", purchase.id, e);
    // Remember why, so the settlement run can try again.
    await admin.from("premium_seat_purchases").update({ refund_reason: reason }).eq("id", purchase.id).is("refund_reason", null);
    return { error: "Stripe couldn't refund it. Try again, or refund it in Stripe's dashboard." };
  }
  const at = new Date().toISOString();
  const { data: marked } = await admin
    .from("premium_seat_purchases")
    .update({ status: "refunded", refunded_at: at, refund_id: refund.id, refund_reason: reason, refunded_by: by, expired_at: at })
    .eq("id", purchase.id)
    .eq("status", "paid")
    .select("id");
  // A second caller got here first: it issues the documents and the notification, once.
  if (!marked?.length) return { ok: true };
  if (removeSeat) {
    await admin.from("auctions").update({ premium_seat_until: null, premium_seat_source: null }).eq("id", purchase.auction_id).eq("premium_seat_source", "paid");
  }
  await refundDocuments(admin, purchase, { id: refund.id, at });
  await admin.from("notifications").insert({
    user_id: purchase.seller_id,
    type: "premium_seat_refunded",
    auction_id: purchase.auction_id,
    data: { amount_cents: purchase.amount_cents, reason },
  });
  await notifyFreedSeats(admin);
  return { ok: true };
}

/** The auction's paid seat (if any). */
export async function paidSeatOf(admin: Admin, auctionId: string): Promise<SeatPurchase | null> {
  const { data } = await admin.from("premium_seat_purchases").select("*").eq("auction_id", auctionId).eq("status", "paid").is("expired_at", null).maybeSingle<SeatPurchase>();
  return data ?? null;
}

/** Withdrawn before it went live: refund the paid seat automatically. */
export async function refundSeatOnWithdrawal(admin: Admin, auctionId: string, statusBefore: string): Promise<void> {
  if (statusBefore === "live") return;
  const seat = await paidSeatOf(admin, auctionId);
  if (seat) await refundSeat(admin, seat.id, { reason: "The auction was withdrawn before it went live.", by: null });
}

/** "Notify me": tells the seller when a featured place frees up. */
export async function joinSeatWaitlist(admin: Admin, sellerId: string, auctionId: string): Promise<void> {
  await admin.from("premium_seat_waitlist").upsert({ auction_id: auctionId, seller_id: sellerId, created_at: new Date().toISOString(), notified_at: null }, { onConflict: "auction_id" });
}

/** A place is free: notify everyone waiting (once), whose auction can still be featured. */
export async function notifyFreedSeats(admin: Admin): Promise<number> {
  const { limit } = await seatSettings(admin);
  if ((await activePaidSeats(admin)) >= limit) return 0;
  const { data: waiting } = await admin
    .from("premium_seat_waitlist")
    .select("auction_id, seller_id, auction:auctions!inner(status, ends_at)")
    .is("notified_at", null)
    .in("auction.status", ["upcoming", "live"])
    .returns<{ auction_id: string; seller_id: string }[]>();
  if (!waiting?.length) return 0;
  await admin.from("notifications").insert(waiting.map((w) => ({ user_id: w.seller_id, type: "premium_seat_available", auction_id: w.auction_id, data: {} })));
  await admin.from("premium_seat_waitlist").update({ notified_at: new Date().toISOString() }).in("auction_id", waiting.map((w) => w.auction_id));
  return waiting.length;
}

// -----------------------------------------------------------------------------
// Documents: the same invoice and receipt series as the buyer's premium; the purchase's
// id stands where the buyer's payment id is. VAT: the car's country, included.
// -----------------------------------------------------------------------------
async function seatContext(admin: Admin, purchase: SeatPurchase) {
  const [{ data: a }, seller] = await Promise.all([
    admin.from("auctions").select(AUCTION_COLUMNS).eq("id", purchase.auction_id).maybeSingle<SeatAuction>(),
    partyContact(admin, purchase.seller_id),
  ]);
  // A seller with a VIES-valid VAT number in another EU country than Estonia is invoiced with
  // 0% VAT, reverse charge (DECISIONS.md point 20); the amount charged stays the same.
  const business = await getBusinessProfile(purchase.seller_id, admin);
  const vatCountryOfBusiness = business?.vat_status === "valid" ? vatCountry(business.vat_number) : null;
  const reverse = vatCountryOfBusiness !== null && vatCountryOfBusiness !== "EE" && business?.vat_number ? { vatNumber: business.vat_number, company: business.company_name } : null;
  return { a, seller, vat: reverse ? { country: vatCountryOfBusiness!, rate: 0 } : vatRateFor(a?.location_country), reverse };
}

const asPayment = (p: SeatPurchase) => ({ id: p.id, auction_id: p.auction_id, winner_id: p.seller_id });

export async function ensureSeatInvoice(admin: Admin, purchaseId: string): Promise<InvoiceRow | null> {
  const { data: found } = await admin.from("invoices").select("*").eq("buyer_payment_id", purchaseId).eq("kind", "invoice").maybeSingle<InvoiceRow>();
  if (found) return found;
  const { data: purchase } = await admin.from("premium_seat_purchases").select("*").eq("id", purchaseId).maybeSingle<SeatPurchase>();
  if (!purchase || (purchase.status !== "paid" && purchase.status !== "refunded")) return null;
  const { a, seller, vat, reverse } = await seatContext(admin, purchase);
  return issueInvoiceRow(admin, {
    kind: "invoice",
    payment: asPayment(purchase),
    creditedId: null,
    totalCents: purchase.amount_cents,
    vat,
    details: {
      issuer: { ...COMPANY, addressLines: [...COMPANY.addressLines] },
      buyer: reverse
        ? { name: reverse.company, email: seller.email, vatNumber: reverse.vatNumber }
        : { name: seller.fullName ?? "Biddr member", email: seller.email },
      ...(reverse ? { reverseCharge: true } : {}),
      line: { description: `Premium seat: ${a?.title ?? "car"}`, winningBid: null, basis: SEAT_DESCRIPTION, carCountry: a?.location_country ?? vat.country },
      payments: [{ label: "Paid by card", amountCents: purchase.amount_cents, reference: purchase.payment_intent_id }],
      paidAt: purchase.paid_at,
      product: "premium_seat",
    },
  });
}

async function ensureSeatCreditNote(admin: Admin, purchaseId: string): Promise<InvoiceRow | null> {
  const { data: found } = await admin.from("invoices").select("*").eq("buyer_payment_id", purchaseId).eq("kind", "credit_note").maybeSingle<InvoiceRow>();
  if (found) return found;
  const invoice = await ensureSeatInvoice(admin, purchaseId);
  const { data: purchase } = await admin.from("premium_seat_purchases").select("*").eq("id", purchaseId).maybeSingle<SeatPurchase>();
  if (!invoice || !purchase || purchase.status !== "refunded") return null;
  return issueInvoiceRow(admin, {
    kind: "credit_note",
    payment: asPayment(purchase),
    creditedId: invoice.id,
    totalCents: -invoice.total_cents,
    vat: { country: invoice.vat_country, rate: Number(invoice.vat_rate) },
    details: {
      ...invoice.details,
      payments: [{ label: "Refunded to the card", amountCents: -invoice.total_cents, reference: purchase.refund_id }],
      paidAt: null,
      credits: { number: invoice.number, issuedAt: invoice.issued_at },
    },
  });
}

export async function ensureSeatReceipt(admin: Admin, purchaseId: string): Promise<ReceiptRow | null> {
  const { data: found } = await admin.from("receipts").select("*").eq("buyer_payment_id", purchaseId).eq("type", "payment").maybeSingle<ReceiptRow>();
  if (found) return storeAndNotify(admin, found);
  const { data: purchase } = await admin.from("premium_seat_purchases").select("*").eq("id", purchaseId).maybeSingle<SeatPurchase>();
  if (!purchase || (purchase.status !== "paid" && purchase.status !== "refunded") || !purchase.paid_at) return null;
  const invoice = await ensureSeatInvoice(admin, purchaseId);
  if (!invoice) return null;
  const { a, seller } = await seatContext(admin, purchase);
  const card = await cardOf(purchase.payment_intent_id);
  const charges: ReceiptCharge[] = [
    { kind: "card_charge", label: "Charged to card", amountCents: purchase.amount_cents, paymentIntent: purchase.payment_intent_id, ...card, at: card.at ?? purchase.paid_at },
  ];
  const details: ReceiptDetails = {
    payee: { ...COMPANY, addressLines: [...COMPANY.addressLines] },
    payer: { name: seller.fullName ?? "Biddr member", email: seller.email },
    reference: { invoiceNumber: invoice.number, auctionTitle: a?.title ?? "car", vin: a?.vin ?? null, auctionEndedAt: null },
    line: { description: `Premium seat: ${a?.title ?? "car"}`, winningBid: null, basis: SEAT_DESCRIPTION, premium: purchase.amount_cents / 100 },
    product: "premium_seat",
  };
  const { netCents, vatCents } = splitVat(purchase.amount_cents, Number(invoice.vat_rate));
  const { data, error } = await admin
    .rpc("issue_receipt", {
      p_type: "payment",
      p_buyer_payment_id: purchase.id,
      p_auction_id: purchase.auction_id,
      p_buyer_id: purchase.seller_id,
      p_invoice_id: invoice.id,
      p_refunds_receipt_id: null,
      p_stripe_refund_ids: [],
      p_amount: purchase.amount_cents,
      p_net_cents: netCents,
      p_vat_cents: vatCents,
      p_vat_rate: invoice.vat_rate,
      p_vat_country: invoice.vat_country,
      p_charges: charges,
      p_details: details,
      p_issued_at: purchase.paid_at,
    })
    .single<ReceiptRow>();
  if (error || !data) throw new Error(`issue_receipt failed: ${error?.message ?? "no row"}`);
  return storeAndNotify(admin, data);
}

async function ensureSeatRefundReceipt(admin: Admin, purchaseId: string, refund: { id: string; at: string }): Promise<ReceiptRow | null> {
  const original = await ensureSeatReceipt(admin, purchaseId);
  const { data: purchase } = await admin.from("premium_seat_purchases").select("*").eq("id", purchaseId).maybeSingle<SeatPurchase>();
  if (!original || !purchase) return null;
  const card = original.charges[0];
  const { netCents, vatCents } = splitVat(purchase.amount_cents, Number(original.vat_rate));
  const { data, error } = await admin
    .rpc("issue_receipt", {
      p_type: "refund",
      p_buyer_payment_id: purchase.id,
      p_auction_id: purchase.auction_id,
      p_buyer_id: purchase.seller_id,
      p_invoice_id: original.invoice_id,
      p_refunds_receipt_id: original.id,
      p_stripe_refund_ids: [refund.id],
      p_amount: purchase.amount_cents,
      p_net_cents: netCents,
      p_vat_cents: vatCents,
      p_vat_rate: original.vat_rate,
      p_vat_country: original.vat_country,
      p_charges: [
        {
          kind: "refund",
          label: "Refunded to card",
          amountCents: purchase.amount_cents,
          paymentIntent: purchase.payment_intent_id,
          charge: card?.charge ?? null,
          refund: refund.id,
          brand: card?.brand ?? null,
          last4: card?.last4 ?? null,
          at: refund.at,
        },
      ],
      p_details: { ...original.details, refunds: { receiptNumber: original.number, invoiceNumber: original.details.reference.invoiceNumber } },
      p_issued_at: refund.at,
    })
    .maybeSingle<ReceiptRow>();
  if (error) throw new Error(`issue_receipt failed: ${error.message}`);
  return data ? storeAndNotify(admin, data) : null;
}
