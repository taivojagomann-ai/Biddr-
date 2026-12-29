// Area 51: "Reset for testing" (DECISIONS.md point 52), staging only. The test site is built as a staging site
// (NEXT_PUBLIC_APP_ENV=staging), so the button shows here; the production side is checked through the one rule
// the button and the route share (a production build can't be started next to this one).
// - the rule: allowed only on "staging" with a Stripe test key; production (and anything else) is refused with a 403;
// - the route: signed out 401, another seller 403, the seller (or an admin) can reset;
// - a reset clears bids, holds, payments, offers, seat purchases, documents and notifications, keeps the listing, starts it
//   again as live and logs "test.reset"; the next end makes a fresh payment for the NEW winner;
// - an old payment of an earlier end is never settled.
import { test, expect, signIn } from "../support/fixtures";
import { bid, createAuction, createUser, getAuction, iso, readyBidder, runJob, service, setAuction } from "../support/factory";
import { soldAuction, settle } from "../support/premium";
import { RESET_CONFIRM, RESET_LABEL, testResetAllowed, testResetRefusal, testResetVisible } from "../../lib/test-reset-guard";

test.describe.configure({ mode: "serial" });
test.skip(({ isMobile }) => isMobile, "runs once");

async function count(table: string, auctionId: string): Promise<number> {
  const { count: n } = await service().from(table).select("*", { count: "exact", head: true }).eq("auction_id", auctionId);
  return n ?? 0;
}

test("the rule: staging with a test key only; production, anything else and a live key are refused with 403", async () => {
  expect(testResetAllowed("staging", "sk_test_x")).toBe(true);
  expect(testResetAllowed(" Staging ", "sk_test_x")).toBe(true);
  expect(testResetAllowed("production", "sk_test_x")).toBe(false);
  expect(testResetAllowed("production", "sk_live_x")).toBe(false);
  expect(testResetAllowed("staging", "sk_live_x")).toBe(false);
  expect(testResetAllowed(undefined, "sk_test_x")).toBe(false);
  expect(testResetAllowed("development", "sk_test_x")).toBe(false);
  expect(testResetVisible("production")).toBe(false);
  expect(testResetVisible(undefined)).toBe(false);
  expect(testResetVisible("staging")).toBe(true);
  expect(testResetRefusal().status).toBe(403);
});

test("the route: signed out, another seller, then the seller", async ({ page, context, request }) => {
  const s = await soldAuction(5_000, "ok");
  await settle(request);
  const other = await createUser({ role: "seller" });
  const post = (p: typeof page) => p.request.post("/api/staging/reset-auction", { data: { auctionId: s.auctionId, minutes: 3 } });
  expect((await request.post("/api/staging/reset-auction", { data: { auctionId: s.auctionId, minutes: 3 } })).status()).toBe(401);
  await signIn(context, other);
  expect((await post(page)).status()).toBe(403);
  expect((await getAuction<{ status: string }>(s.auctionId)).status).toBe("sold");
  await signIn(context, s.seller);
  expect((await page.request.post("/api/staging/reset-auction", { data: { auctionId: s.auctionId, minutes: 0 } })).status()).toBe(400);
  expect((await post(page)).status()).toBe(200);
});

test("the button on My listings: label, badge, confirm text; the reset clears everything and the next end makes a fresh payment for the new winner", async ({ page, context, request }) => {
  const s = await soldAuction(5_000, "ok");
  // The sale's own settlement (invoice, receipt, notifications) is finished before the reset.
  await settle(request);
  // Things that must go with the reset.
  await service().from("premium_seat_waitlist").insert({ auction_id: s.auctionId, seller_id: s.seller.id });
  const before = {
    bids: await count("bids", s.auctionId),
    holds: await count("bid_holds", s.auctionId),
    payments: await count("buyer_payments", s.auctionId),
    notifications: await count("notifications", s.auctionId),
  };
  expect(before.bids).toBeGreaterThan(0);
  expect(before.payments).toBe(1);

  await signIn(context, s.seller);
  await page.goto("/account/listings");
  const button = page.getByRole("button", { name: new RegExp(`^${RESET_LABEL}`) }).filter({ hasText: s.title });
  await expect(button).toBeVisible();
  await expect(button).toContainText("Test only");
  await button.click();
  await expect(page.getByText(RESET_CONFIRM)).toBeVisible();
  await page.getByLabel("Minutes until it ends").fill("5");
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(page.getByText(/Reset done\. The auction is live and ends at/)).toBeVisible();

  const a = await getAuction<Record<string, unknown>>(s.auctionId);
  expect(a).toMatchObject({ status: "live", bid_count: 0, current_bid: null, leading_bidder_id: null, reserve_met: false, premium_seat_until: null, premium_seat_source: null, sold_via: null, final_price: null, buyer_id: null, title: s.title, seller_id: s.seller.id });
  const minutesLeft = (Date.parse(a.ends_at as string) - Date.now()) / 60_000;
  expect(minutesLeft).toBeGreaterThan(3.5);
  expect(minutesLeft).toBeLessThan(5.2);
  for (const table of ["bids", "bid_holds", "buyer_payments", "second_chance_offers", "post_auction_offers", "premium_seat_purchases", "premium_seat_waitlist", "invoices", "receipts", "conversations", "notifications"]) {
    expect(await count(table, s.auctionId), table).toBe(0);
  }
  const { data: log } = await service().from("admin_actions").select("action, details").eq("auction_id", s.auctionId).eq("action", "test.reset");
  expect(log).toHaveLength(1);
  expect(log![0]!.details).toMatchObject({ from_status: "sold", minutes: 5 });

  // A new winner; the end of the auction makes a fresh payment for them, not the old one.
  const winner2 = await readyBidder(s.auctionId, { fullName: "Newa Winner", phone: "+358401234568" });
  await service().from("profiles").update({ stripe_customer_id: `cus_e2e${winner2.id.replace(/-/g, "")}` }).eq("id", winner2.id);
  expect((await bid(winner2, s.auctionId, 6_000)).error).toBeNull();
  await setAuction(s.auctionId, { ends_at: iso(-1000) });
  await expect
    .poll(async () => {
      await runJob("advance_auction_states");
      return (await getAuction<{ status: string }>(s.auctionId)).status;
    })
    .toBe("sold");
  const { data: payment } = await service().from("buyer_payments").select("id, winner_id, winning_bid, auction_ends_at").eq("auction_id", s.auctionId).single();
  expect(payment).toMatchObject({ winner_id: winner2.id, winning_bid: 6_000 });
  expect(payment!.auction_ends_at).not.toBeNull();
  expect(payment!.winner_id).not.toBe(s.winner.id);
});

test("settlement never settles a payment of an earlier end", async ({ request }) => {
  const s = await soldAuction(5_000, "ok");
  // The auction's end moves (as after a reset) while the old payment is still waiting.
  await service().from("buyer_payments").update({ status: "pending", attempts: 0, last_attempt_at: null }).eq("id", s.paymentId);
  await service().from("buyer_payments").update({ auction_ends_at: iso(-3_600_000) }).eq("id", s.paymentId);
  await settle(request);
  const { data: p } = await service().from("buyer_payments").select("status, failure_reason").eq("id", s.paymentId).single();
  expect(p!.status).toBe("cancelled");
  expect(p!.failure_reason).toMatch(/earlier end/);
});

test("a draft can't be reset", async ({ page, context }) => {
  const seller = await createUser({ role: "seller" });
  const draft = await createAuction({ seller, status: "draft" });
  await signIn(context, seller);
  const res = await page.request.post("/api/staging/reset-auction", { data: { auctionId: draft.id, minutes: 3 } });
  expect(res.status()).toBe(409);
});
