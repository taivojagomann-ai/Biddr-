// Area 35: the card hold covers the whole buyer fee (Bidding Terms section 4, migration 0044).
// - The database refuses a bid that the hold doesn't cover, or whose hold couldn't be renewed.
// - /api/stripe/hold sizes the hold from the bid (fee plus 20%, at most EUR 3,500), raises it with an
//   incremental authorisation or replaces it with a new hold (the old one is cancelled afterwards).
// - /api/stripe/reauthorize renews holds that would lapse before the auction ends, and blocks new
//   bids (with a notification) when the bank refuses.
// - Settlement captures the whole fee from a full hold; an older EUR 500 hold keeps the old flow (spec 17).
// Stripe is stripe-mock plus the simulator in lib/stripe-sim.ts (hold ids: "amtNNN" is the amount,
// "noincr" no incremental authorisation, "expiring" lapses within the hour, "authreq" needs the bank).
import { test, expect, signIn } from "../support/fixtures";
import { APP_URL, CRON_SECRET } from "../support/env";
import {
  bidWithoutTopUp, createAuction, createUser, iso, notificationsFor, premiumOf, service, setAuction, type TestUser,
} from "../support/factory";
import { markPaidInBrowser, payment, settle, soldAuction } from "../support/premium";

test.skip(({ isMobile }) => isMobile, "server checks");

const DAY = 24 * 3_600_000;
const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function liveAuction() {
  const seller = await createUser({ role: "seller" });
  return createAuction({ seller, startingBid: 5_000 });
}

/** A member with an open hold on the auction: `pi` is the hold's PaymentIntent id (its name says how Stripe behaves). */
async function holder(auctionId: string, pi: string, amount: number, extra: Record<string, unknown> = {}): Promise<TestUser> {
  const user = await createUser({ verifiedBidder: true });
  await service().from("profiles").update({ stripe_customer_id: `cus_e2e${user.id.replace(/-/g, "")}` }).eq("id", user.id);
  const { error } = await service()
    .from("bid_holds")
    .insert({ auction_id: auctionId, user_id: user.id, stripe_payment_intent_id: pi, amount, status: "authorized", ...extra });
  expect(error).toBeNull();
  return user;
}

const holdOf = async (userId: string, auctionId: string) =>
  (await service().from("bid_holds").select("*").eq("user_id", userId).eq("auction_id", auctionId).in("status", ["pending", "authorized"]).single()).data!;

test.describe("the database", () => {
  test("a bid needs a hold that covers the buyer fee on it", async () => {
    const a = await liveAuction();
    const user = await holder(a.id, `pi_e2e_hold_ok_${uniq()}`, 500);
    // EUR 500 covers a fee of up to 500: bids up to 10,000.
    expect((await bidWithoutTopUp(user, a.id, 10_000)).error).toBeNull();
    const other = await holder(a.id, `pi_e2e_hold_ok_${uniq()}`, 500);
    // 12,000 has a fee of 600.
    const refused = await bidWithoutTopUp(other, a.id, 12_000);
    expect(refused.error?.message).toBe("HOLD_TOO_SMALL");
    expect(refused.error?.details).toBe("600");
    await service().from("bid_holds").update({ amount: 720 }).eq("user_id", other.id).eq("auction_id", a.id);
    expect((await bidWithoutTopUp(other, a.id, 12_000)).error).toBeNull();
  });

  test("a hold whose renewal failed blocks new bids until a new card is held", async () => {
    const a = await liveAuction();
    const user = await holder(a.id, `pi_e2e_hold_ok_${uniq()}`, 500, { reauth_failed_at: new Date().toISOString() });
    expect((await bidWithoutTopUp(user, a.id, 6_000)).error?.message).toBe("HOLD_RENEWAL_NEEDED");
    await service().from("bid_holds").update({ reauth_failed_at: null }).eq("user_id", user.id).eq("auction_id", a.id);
    expect((await bidWithoutTopUp(user, a.id, 6_000)).error).toBeNull();
  });
});

test.describe("the hold route", () => {
  test("a first hold is the fee plus 20%, at most EUR 3,500, and needs a bidAmount", async ({ page, context }) => {
    const a = await liveAuction();
    const user = await createUser();
    await signIn(context, user);

    const missing = await page.request.post("/api/stripe/hold", { data: { auctionId: a.id } });
    expect(missing.status()).toBe(400);

    // 12,000: fee 600, hold 720.
    const res = await page.request.post("/api/stripe/hold", { data: { auctionId: a.id, bidAmount: 12_000 } });
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ status: "requires_payment", amountEur: 720 });
    expect(await holdOf(user.id, a.id)).toMatchObject({ amount: 720, status: "pending" });

    // The same request resumes the same hold.
    const again = await page.request.post("/api/stripe/hold", { data: { auctionId: a.id, bidAmount: 12_000 } });
    expect(await again.json()).toMatchObject({ status: "requires_payment", amountEur: 720 });

    // A bid above 70,000 has the largest fee, 3,500; the buffer never takes the hold past that.
    const big = await createUser();
    await signIn(context, big);
    const bigRes = await page.request.post("/api/stripe/hold", { data: { auctionId: a.id, bidAmount: 100_000 } });
    expect(await bigRes.json()).toMatchObject({ status: "requires_payment", amountEur: 3_500 });
  });

  test("a hold that already covers the bid is left alone", async ({ page, context }) => {
    const a = await liveAuction();
    const pi = `pi_e2e_hold_ok_amt720_${uniq()}`;
    const user = await holder(a.id, pi, 720);
    await signIn(context, user);
    const res = await page.request.post("/api/stripe/hold", { data: { auctionId: a.id, bidAmount: 14_000 } }); // fee 700
    expect(await res.json()).toEqual({ status: "authorized", amountEur: 720 });
    expect((await holdOf(user.id, a.id)).stripe_payment_intent_id).toBe(pi);
  });

  test("a bigger bid raises the hold with an incremental authorisation", async ({ page, context }) => {
    const a = await liveAuction();
    const pi = `pi_e2e_hold_ok_amt420_${uniq()}`;
    const user = await holder(a.id, pi, 420);
    await signIn(context, user);
    const res = await page.request.post("/api/stripe/hold", { data: { auctionId: a.id, bidAmount: 12_000 } }); // fee 600, hold 720
    expect(await res.json()).toEqual({ status: "authorized", amountEur: 720, increased: true });
    // The same PaymentIntent, bigger: nothing replaced.
    expect(await holdOf(user.id, a.id)).toMatchObject({ stripe_payment_intent_id: pi, amount: 720, status: "authorized" });
  });

  test("without incremental support a new hold on the saved card replaces it, and the old one is cancelled after", async ({ page, context }) => {
    const a = await liveAuction();
    const old = `pi_e2e_hold_ok_noincr_amt420_${uniq()}`;
    const user = await holder(a.id, old, 420);
    await signIn(context, user);
    const res = await page.request.post("/api/stripe/hold", { data: { auctionId: a.id, bidAmount: 12_000 } });
    expect(await res.json()).toEqual({ status: "authorized", amountEur: 720, increased: true });
    const row = await holdOf(user.id, a.id);
    expect(row).toMatchObject({ amount: 720, status: "authorized", pending_payment_intent_id: null, stale_payment_intent_id: null });
    expect(row.stripe_payment_intent_id).toMatch(/^pi_e2e_new_hold_ok_amt720_/);
    // The member can still bid with it.
    expect((await bidWithoutTopUp(user, a.id, 12_000)).error).toBeNull();
  });

  test("when the bank wants the member to confirm, nothing changes until they do; then the hold is replaced", async ({ page, context }) => {
    const a = await liveAuction();
    const old = `pi_e2e_hold_authreq_noincr_amt420_${uniq()}`;
    const user = await holder(a.id, old, 420);
    await signIn(context, user);
    const res = await page.request.post("/api/stripe/hold", { data: { auctionId: a.id, bidAmount: 12_000 } });
    const body = await res.json();
    expect(body).toMatchObject({ status: "requires_payment", amountEur: 720 });
    // Still the old hold, with the new one waiting for the member.
    const waiting = await holdOf(user.id, a.id);
    expect(waiting).toMatchObject({ stripe_payment_intent_id: old, amount: 420, pending_payment_intent_id: body.paymentIntentId, pending_amount: 720 });
    expect((await bidWithoutTopUp(user, a.id, 12_000)).error?.message).toBe("HOLD_TOO_SMALL");

    // The member confirms in the browser; the server re-reads the PaymentIntent and switches.
    markPaidInBrowser(body.paymentIntentId);
    const confirm = await page.request.post("/api/stripe/hold/confirm", { data: { paymentIntentId: body.paymentIntentId } });
    expect(confirm.status()).toBe(200);
    expect(await confirm.json()).toMatchObject({ status: "authorized", amountEur: 720 });
    const done = await holdOf(user.id, a.id);
    expect(done).toMatchObject({ stripe_payment_intent_id: body.paymentIntentId, amount: 720, pending_payment_intent_id: null });
    expect((await bidWithoutTopUp(user, a.id, 12_000)).error).toBeNull();
  });

  test("a hold that can't be raised keeps the old one: a declined card changes nothing", async ({ page, context }) => {
    const a = await liveAuction();
    const old = `pi_e2e_hold_declined_noincr_amt420_${uniq()}`;
    const user = await holder(a.id, old, 420);
    await signIn(context, user);
    const res = await page.request.post("/api/stripe/hold", { data: { auctionId: a.id, bidAmount: 12_000 } });
    expect(await res.json()).toMatchObject({ status: "requires_payment", amountEur: 720 });
    expect(await holdOf(user.id, a.id)).toMatchObject({ stripe_payment_intent_id: old, amount: 420, status: "authorized" });
  });
});

test.describe("renewal", () => {
  const renew = (request: import("@playwright/test").APIRequestContext) =>
    request.get(`${APP_URL}/api/stripe/reauthorize`, { headers: { authorization: `Bearer ${CRON_SECRET}` } });

  test("the job is protected", async ({ request }) => {
    expect((await request.get(`${APP_URL}/api/stripe/reauthorize`)).status()).toBe(401);
  });

  test("a hold that lapses before the auction ends gets a new hold of the same size", async ({ request }) => {
    const a = await liveAuction();
    await setAuction(a.id, { ends_at: iso(3 * DAY) });
    const old = `pi_e2e_hold_ok_expiring_amt720_${uniq()}`;
    const user = await holder(a.id, old, 720, { capture_before: new Date(Date.now() + 3_600_000).toISOString() });
    expect((await renew(request)).status()).toBe(200);
    const row = await holdOf(user.id, a.id);
    expect(row.stripe_payment_intent_id).toMatch(/^pi_e2e_new_hold_ok_amt720_/);
    expect(row).toMatchObject({ amount: 720, status: "authorized", reauth_failed_at: null });
    expect(await notificationsFor(user, "hold_renewal_needed")).toHaveLength(0);
  });

  test("a hold that lapses only after the auction ends is left alone", async ({ request }) => {
    const a = await liveAuction();
    await setAuction(a.id, { ends_at: iso(2 * 3_600_000) });
    const old = `pi_e2e_hold_ok_amt720_${uniq()}`;
    const user = await holder(a.id, old, 720, { capture_before: new Date(Date.now() + 10 * 3_600_000).toISOString() });
    await renew(request);
    expect((await holdOf(user.id, a.id)).stripe_payment_intent_id).toBe(old);
  });

  test("when the bank refuses: bids stay, new bids are blocked, the member is told once, a new card puts it right", async ({ page, context, request }) => {
    const a = await liveAuction();
    await setAuction(a.id, { ends_at: iso(3 * DAY) });
    const old = `pi_e2e_hold_authreq_expiring_amt720_${uniq()}`;
    const user = await holder(a.id, old, 720, { capture_before: new Date(Date.now() + 3_600_000).toISOString() });
    expect((await bidWithoutTopUp(user, a.id, 12_000)).error).toBeNull();

    await renew(request);
    await renew(request); // a second run doesn't tell them again
    const failed = await holdOf(user.id, a.id);
    expect(failed.reauth_failed_at).not.toBeNull();
    expect(failed.stripe_payment_intent_id).toBe(old);
    expect(await notificationsFor(user, "hold_renewal_needed")).toHaveLength(1);
    const { count } = await service().from("bids").select("id", { count: "exact", head: true }).eq("auction_id", a.id).eq("bidder_id", user.id);
    expect(count).toBe(1); // the bid stays
    const other = await holder(a.id, `pi_e2e_hold_ok_${uniq()}`, 900);
    expect((await bidWithoutTopUp(other, a.id, 13_000)).error).toBeNull();
    expect((await bidWithoutTopUp(user, a.id, 14_000)).error?.message).toBe("HOLD_RENEWAL_NEEDED");

    // Adding a card: a new hold for the member to confirm; confirming it lifts the block.
    await signIn(context, user);
    const res = await page.request.post("/api/stripe/hold", { data: { auctionId: a.id, bidAmount: 14_000 } });
    const body = await res.json();
    expect(body).toMatchObject({ status: "requires_payment" });
    markPaidInBrowser(body.paymentIntentId);
    expect((await page.request.post("/api/stripe/hold/confirm", { data: { paymentIntentId: body.paymentIntentId } })).status()).toBe(200);
    const fixed = await holdOf(user.id, a.id);
    expect(fixed).toMatchObject({ stripe_payment_intent_id: body.paymentIntentId, reauth_failed_at: null });
    expect((await bidWithoutTopUp(user, a.id, 14_000)).error).toBeNull();
  });
});

test.describe("settlement", () => {
  test("a hold that covers the whole fee pays it all: nothing is charged to the saved card", async ({ request }) => {
    const s = await soldAuction(30_000, "ok", { fullHold: true }); // fee 1,500
    expect(premiumOf(30_000)).toBe(1_500);
    await settle(request);
    const p = await payment(s.paymentId);
    expect(p).toMatchObject({ status: "paid", premium_amount: 1_500, captured_from_hold: 1_500, remainder_payment_intent_id: null });
    const { data: hold } = await service().from("bid_holds").select("status").eq("stripe_payment_intent_id", s.holdPi).single();
    expect(hold!.status).toBe("captured");
  });

  test("a full hold that expired: the saved card is the fallback", async ({ request }) => {
    const s = await soldAuction(30_000, "expired", { fullHold: true });
    await settle(request);
    expect(await payment(s.paymentId)).toMatchObject({ status: "paid", captured_from_hold: 0 });
  });
});
