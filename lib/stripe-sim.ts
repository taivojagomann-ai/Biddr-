import "server-only";

/**
 * END-TO-END TESTS ONLY (E2E_STRIPE_MOCK=true with a test key; see lib/stripe.ts).
 * stripe-mock answers with fixed sample data and can't act out captures, declines
 * or cards that need authentication. For ids the tests make up (pi_e2e_…,
 * pm_e2e_…), this answers like Stripe would; every other request goes to
 * stripe-mock unchanged. Never used with real Stripe.
 *
 * Conventions:
 * - Hold PaymentIntents pi_e2e_…: "expired" in the id → canceled (the hold lapsed);
 *   otherwise requires_capture for €500, or for the amount in the id ("amt1500" = €1,500).
 *   The saved card is pm_e2e_authreq when the id contains "authreq", pm_e2e_declined for
 *   "declined", else pm_e2e_ok. Its charge says it can be captured
 *   until in 7 days ("expiring": in 1 hour). A new bid hold that asks for incremental or extended
 *   authorisation or multicapture is refused like our real account does (payment_intent_invalid_parameter).
 * - A cancelled PaymentIntent is listed in e2e/.state/stripe-sim-canceled.json (a JSON array of
 *   ids), so a test can check that a replaced hold was cancelled.
 * - New bid holds (metadata kind bid_hold): with pm_e2e_ok authorised at once, pm_e2e_authreq and
 *   pm_e2e_declined refused, without a card waiting for the browser (a test lists the id in
 *   e2e/.state/stripe-sim-paid.json once the member "confirmed" it).
 * - Off-session charges with pm_e2e_ok succeed; pm_e2e_authreq fails with
 *   authentication_required; pm_e2e_declined fails with card_declined.
 * - Stripe Identity: a created VerificationSession (vs_e2e_…) sends the member straight
 *   back to its return_url. Reading it back gives the result the test wrote to
 *   e2e/.state/identity-sim.json under the member's id:
 *   { "<user id>": { "status": "verified", "first_name": "…", "last_name": "…", "country": "EE" } }.
 * - Created PaymentIntents (pi_e2e_new_…) are remembered with their metadata,
 *   amount and status; one the test lists in e2e/.state/stripe-sim-paid.json
 *   reads back as succeeded (the winner "paid in the browser").
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

let counter = 0;

/** The amount a made-up hold PaymentIntent holds, in cents: "amt1500" in its id means EUR 1,500, else EUR 500. */
function holdCents(id: string): number {
  const m = /amt(\d+)/.exec(id);
  return (m ? Number(m[1]) : 500) * 100;
}
/** Records a cancelled PaymentIntent where the tests can read it (the app and the tests are separate processes). */
function recordCanceled(id: string): void {
  const dir = join(process.cwd(), "e2e", ".state");
  const file = join(dir, "stripe-sim-canceled.json");
  mkdirSync(dir, { recursive: true });
  const ids = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as string[]) : [];
  if (!ids.includes(id)) writeFileSync(file, JSON.stringify([...ids, id]));
}

/** PaymentIntents this simulator created: their metadata, amount and status, like Stripe keeps them. */
const created = new Map<string, { amount: number; status: string; metadata: Record<string, string> }>();

/**
 * PaymentIntents the test says the winner paid in the browser (Stripe Elements
 * can't run in the tests): e2e/.state/stripe-sim-paid.json, a JSON array of ids.
 */
function paidInBrowser(id: string): boolean {
  const file = join(process.cwd(), "e2e", ".state", "stripe-sim-paid.json");
  if (!existsSync(file)) return false;
  try {
    return (JSON.parse(readFileSync(file, "utf8")) as string[]).includes(id);
  } catch {
    return false;
  }
}

function metadataOf(body: URLSearchParams): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of body) {
    const m = /^metadata\[(.+)\]$/.exec(k);
    if (m) out[m[1]!] = v;
  }
  return out;
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "request-id": "req_e2e_sim" } });

function receipt(piId: string) {
  const captureBefore = Math.floor(Date.now() / 1000) + (piId.includes("expiring") ? 3600 : 7 * 86_400);
  return {
    id: `ch_${piId}`,
    object: "charge",
    payment_intent: piId,
    created: Math.floor(Date.now() / 1000),
    receipt_url: `https://pay.stripe.com/receipts/e2e/${piId}`,
    payment_method_details: {
      type: "card",
      card: {
        brand: "visa",
        last4: "4242",
        capture_before: captureBefore,
      },
    },
  };
}

/**
 * Refunds this simulator made for premium-seat PaymentIntents, kept in e2e/.state/stripe-sim-seat-refunds.json
 * ({ "<pi id>": [{ "id", "amount" }] }) so the tests can count them. Like Stripe, a second full refund of the
 * same payment is refused with charge_already_refunded.
 */
const SEAT_REFUNDS = join(process.cwd(), "e2e", ".state", "stripe-sim-seat-refunds.json");
function seatRefunds(): Record<string, { id: string; amount: number }[]> {
  try {
    return existsSync(SEAT_REFUNDS) ? (JSON.parse(readFileSync(SEAT_REFUNDS, "utf8")) as Record<string, { id: string; amount: number }[]>) : {};
  } catch {
    return {};
  }
}

/**
 * Refunds made outside Biddr (e.g. a partial refund in Stripe's dashboard), as the test
 * wrote them to e2e/.state/stripe-sim-refunds.json: { "<charge id>": [{ "id", "amount" }] }.
 */
function refundsOf(chargeId: string): { id: string; amount: number }[] {
  const file = join(process.cwd(), "e2e", ".state", "stripe-sim-refunds.json");
  if (!existsSync(file)) return [];
  try {
    return (JSON.parse(readFileSync(file, "utf8")) as Record<string, { id: string; amount: number }[]>)[chargeId] ?? [];
  } catch {
    return [];
  }
}

function paymentIntent(id: string, fields: Record<string, unknown>) {
  return {
    id,
    object: "payment_intent",
    currency: "eur",
    client_secret: `${id}_secret_e2e`,
    metadata: {},
    latest_charge: null,
    last_payment_error: null,
    ...fields,
  };
}

function holdPaymentMethod(id: string): string {
  if (id.includes("authreq")) return "pm_e2e_authreq";
  if (id.includes("declined")) return "pm_e2e_declined";
  return "pm_e2e_ok";
}

/** Identity sessions this simulator created: their member (metadata.user_id). */
const identitySessions = new Map<string, Record<string, string>>();

function identityResult(userId: string | undefined): { status: string; first_name?: string; last_name?: string; country?: string } | null {
  const file = join(process.cwd(), "e2e", ".state", "identity-sim.json");
  if (!userId || !existsSync(file)) return null;
  try {
    return (JSON.parse(readFileSync(file, "utf8")) as Record<string, { status: string }>)[userId] ?? null;
  } catch {
    return null;
  }
}

function identitySession(id: string, metadata: Record<string, string>) {
  const result = identityResult(metadata.user_id);
  const status = result?.status ?? "requires_input";
  return {
    id,
    object: "identity.verification_session",
    type: "document",
    status,
    metadata,
    url: null,
    verified_outputs: status === "verified" ? { first_name: result?.first_name ?? null, last_name: result?.last_name ?? null } : null,
    last_verification_report:
      status === "verified" ? { id: `vr_${id}`, object: "identity.verification_report", document: { issuing_country: result?.country ?? null } } : null,
  };
}

/** Returns a simulated response, or null to let stripe-mock answer. */
export function simulateStripe(method: string, url: URL, body: URLSearchParams): Response | null {
  const path = url.pathname;

  // Admin → Finance reads Stripe's fees from the balance transactions. Known fees in
  // March 2021 (Estonian time), a failure in April 2021, nothing in other months.
  if (method === "GET" && path === "/v1/balance_transactions") {
    const gte = Number(url.searchParams.get("created[gte]") ?? 0);
    const lt = Number(url.searchParams.get("created[lt]") ?? 0);
    const april2021 = Date.UTC(2021, 3, 15) / 1000;
    if (gte <= april2021 && april2021 < lt) return json({ error: { type: "api_error", message: "simulated outage" } }, 500);
    const at = (day: number) => Date.UTC(2021, 2, day, 12) / 1000;
    const tx = (id: string, type: string, created: number, amount: number, fee: number, currency = "eur") => ({
      id: `txn_e2e_${id}`,
      object: "balance_transaction",
      type,
      created,
      amount,
      fee,
      net: amount - fee,
      currency,
      status: "available",
    });
    const all = [
      tx("charge1", "charge", at(5), 150_000, 2_275),
      tx("payment1", "payment", at(6), 2_900, 65),
      tx("refund1", "refund", at(7), -2_900, -15),
      tx("identity", "stripe_fee", at(20), -150, 0),
      tx("usd", "charge", at(21), 1_000, 59, "usd"),
      tx("nofee", "payout", at(22), -100_000, 0),
    ].filter((t) => t.created >= gte && t.created < lt);
    return json({ object: "list", url: "/v1/balance_transactions", has_more: false, data: all });
  }

  if (method === "POST" && path === "/v1/identity/verification_sessions") {
    const metadata = metadataOf(body);
    // The member's id is part of the session id, so reading it back works from any route.
    const id = `vs_e2e_${(metadata.user_id ?? "").replace(/-/g, "")}_${Date.now().toString(36)}${counter++}`;
    identitySessions.set(id, metadata);
    // The hosted page is skipped: the member comes straight back.
    return json({ ...identitySession(id, metadata), status: "requires_input", url: body.get("return_url") });
  }
  const vsMatch = /^\/v1\/identity\/verification_sessions\/(vs_e2e_[A-Za-z0-9_]+)$/.exec(path);
  if (vsMatch) {
    const id = vsMatch[1]!;
    const hex = /^vs_e2e_([0-9a-f]{32})_/.exec(id)?.[1];
    const userId = hex ? `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` : "";
    return json(identitySession(id, identitySessions.get(id) ?? { user_id: userId }));
  }
  const piMatch = /^\/v1\/payment_intents\/(pi_e2e[A-Za-z0-9_]+)(\/(capture|cancel|confirm))?$/.exec(path);

  if (piMatch) {
    const id = piMatch[1]!;
    const action = piMatch[3];
    const made = created.get(id);
    const heldCents = made?.amount ?? holdCents(id);
    if (action === "capture") {
      const cents = Number(body.get("amount_to_capture") ?? heldCents);
      return json(paymentIntent(id, { status: "succeeded", amount: heldCents, amount_received: cents, amount_capturable: 0, latest_charge: receipt(id) }));
    }
    if (action === "cancel") {
      recordCanceled(id);
      return json(paymentIntent(id, { status: "canceled", amount: heldCents, amount_capturable: 0 }));
    }
    if (made && made.metadata.kind === "bid_hold") {
      // A bid hold this simulator created: authorised at once with a saved card, or once the browser "confirmed" it.
      const status = made.status === "requires_capture" || paidInBrowser(id) ? "requires_capture" : made.status;
      const held = status === "requires_capture";
      return json(paymentIntent(id, {
        status,
        amount: made.amount,
        amount_capturable: held ? made.amount : 0,
        payment_method: made.metadata.pm ?? "pm_e2e_ok",
        capture_method: "manual",
        metadata: made.metadata,
        latest_charge: held ? receipt(id) : null,
      }));
    }
    if (made) {
      const status = paidInBrowser(id) ? "succeeded" : made.status;
      const paid = status === "succeeded";
      return json(
        paymentIntent(id, {
          status,
          amount: made.amount,
          amount_received: paid ? made.amount : 0,
          metadata: made.metadata,
          latest_charge: paid ? receipt(id) : null,
        }),
      );
    }
    // A bidder's card hold.
    const expired = id.includes("expired");
    const cents = holdCents(id);
    return json(
      paymentIntent(id, {
        status: expired ? "canceled" : "requires_capture",
        amount: cents,
        amount_capturable: expired ? 0 : cents,
        payment_method: holdPaymentMethod(id),
        capture_method: "manual",
        // An authorised hold has a charge too (with the card's brand and last 4).
        latest_charge: expired ? null : receipt(id),
      }),
    );
  }

  // Customer ids are unique per member, as in Stripe (stripe-mock answers every request with the same id).
  if (method === "POST" && path === "/v1/customers") {
    const id = `cus_e2e_new_${Date.now().toString(36)}${counter++}`;
    return json({ id, object: "customer", email: body.get("email"), name: body.get("name"), metadata: metadataOf(body) });
  }

  if (method === "POST" && path === "/v1/payment_intents" && body.get("metadata[kind]") === "bid_hold") {
    // Our Stripe account can't use incremental or extended authorisation or multicapture: Stripe refuses a hold that asks.
    for (const key of body.keys()) {
      if (/^payment_method_options\[card\]\[(request_incremental_authorization|request_extended_authorization|request_multicapture)/.test(key)) {
        return json({ error: { type: "invalid_request_error", code: "payment_intent_invalid_parameter", message: "This account is not eligible for the requested card features. See https://stripe.com/docs/payments/flexible-payments", param: key } }, 400);
      }
    }
    const cents = Number(body.get("amount") ?? 0);
    const pm = body.get("payment_method");
    // No underscores after pi_: Stripe.js refuses a client secret whose id isn't letters and digits (the bid dialog mounts its card form with it).
    const id = `pi_e2enewhold${pm === "pm_e2e_ok" ? "ok" : ""}amt${Math.round(cents / 100)}x${Date.now().toString(36)}${counter++}`;
    const metadata = { ...metadataOf(body), ...(pm ? { pm } : {}) };
    if (pm === "pm_e2e_authreq" || pm === "pm_e2e_declined") {
      const authreq = pm === "pm_e2e_authreq";
      return json(
        {
          error: {
            type: "card_error",
            code: authreq ? "authentication_required" : "card_declined",
            message: authreq ? "This payment requires authentication." : "Your card was declined.",
            payment_intent: paymentIntent(id, { status: "requires_payment_method", amount: cents, metadata }),
          },
        },
        402,
      );
    }
    const status = pm ? "requires_capture" : "requires_payment_method";
    created.set(id, { amount: cents, status, metadata });
    return json(paymentIntent(id, {
      status, amount: cents, amount_capturable: pm ? cents : 0, metadata, capture_method: "manual",
      payment_method: pm ?? null, latest_charge: pm ? receipt(id) : null,
    }));
  }

  if (method === "POST" && path === "/v1/payment_intents" && ["buyer_premium", "premium_seat"].includes(body.get("metadata[kind]") ?? "")) {
    const cents = Number(body.get("amount") ?? 0);
    const id = `pi_e2e_new_${cents}_${Date.now().toString(36)}${counter++}`;
    const pm = body.get("payment_method");
    const metadata = metadataOf(body);
    const remember = (status: string) => created.set(id, { amount: cents, status, metadata });
    if (!pm) {
      // On-session (the winner's "Complete payment"): the browser confirms it.
      remember("requires_payment_method");
      return json(paymentIntent(id, { status: "requires_payment_method", amount: cents, metadata }));
    }
    if (pm === "pm_e2e_authreq") {
      remember("requires_payment_method");
      return json(
        {
          error: {
            type: "card_error",
            code: "authentication_required",
            message: "This payment requires authentication.",
            payment_intent: paymentIntent(id, { status: "requires_payment_method", amount: cents }),
          },
        },
        402,
      );
    }
    if (pm === "pm_e2e_declined") {
      remember("requires_payment_method");
      return json(
        {
          error: {
            type: "card_error",
            code: "card_declined",
            decline_code: "generic_decline",
            message: "Your card was declined.",
            payment_intent: paymentIntent(id, { status: "requires_payment_method", amount: cents }),
          },
        },
        402,
      );
    }
    if (pm.startsWith("pm_e2e_")) {
      remember("succeeded");
      return json(paymentIntent(id, { status: "succeeded", amount: cents, amount_received: cents, metadata, latest_charge: receipt(id) }));
    }
  }

  if (method === "GET" && path === "/v1/refunds" && (url.searchParams.get("charge") ?? "").startsWith("ch_pi_e2e")) {
    const charge = url.searchParams.get("charge")!;
    const data = refundsOf(charge).map((r) => ({ id: r.id, object: "refund", amount: r.amount, charge, status: "succeeded", created: Math.floor(Date.now() / 1000) }));
    return json({ object: "list", data, has_more: false, url: "/v1/refunds" });
  }
  if (method === "GET" && path === "/v1/refunds" && (url.searchParams.get("payment_intent") ?? "").startsWith("pi_e2e")) {
    const pi = url.searchParams.get("payment_intent")!;
    const data = (seatRefunds()[pi] ?? []).map((r) => ({ id: r.id, object: "refund", amount: r.amount, payment_intent: pi, status: "succeeded", created: Math.floor(Date.now() / 1000) }));
    return json({ object: "list", data, has_more: false, url: "/v1/refunds" });
  }
  if (method === "POST" && path === "/v1/refunds" && (body.get("payment_intent") ?? "").startsWith("pi_e2e")) {
    const pi = body.get("payment_intent")!;
    const refund = { id: `re_e2e_${Date.now().toString(36)}${counter++}`, amount: Number(body.get("amount") ?? 0) };
    if (created.get(pi)?.metadata.kind === "premium_seat") {
      const all = seatRefunds();
      if (all[pi]?.length) {
        return json({ error: { type: "invalid_request_error", code: "charge_already_refunded", message: "Charge has already been refunded." } }, 400);
      }
      mkdirSync(join(process.cwd(), "e2e", ".state"), { recursive: true });
      writeFileSync(SEAT_REFUNDS, JSON.stringify({ ...all, [pi]: [refund] }));
    }
    return json({
      id: refund.id,
      object: "refund",
      status: "succeeded",
      amount: Number(body.get("amount") ?? 0),
      payment_intent: body.get("payment_intent"),
    });
  }
  return null;
}
