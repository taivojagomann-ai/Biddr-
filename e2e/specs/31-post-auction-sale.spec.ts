// Area 31: the sale after the auction (DECISIONS.md point 12a, migration 0039). When an
// auction ends with the reserve not met and at least one bid, the seller has 7 days to agree
// a sale with the top 3 bidders, one at a time, highest first. Offers, counters, expiry,
// turn order, RLS, the atomic acceptance and the premium payment that follows.
import type { SupabaseClient } from "@supabase/supabase-js";
import { test, expect, signIn, expectAccessible } from "../support/fixtures";
import {
  bid,
  createAuction,
  createUser,
  getAuction,
  iso,
  notificationsFor,
  readyBidder,
  runJob,
  service,
  setAuction,
  type TestUser,
  HOUR,
  DAY,
} from "../support/factory";
import { anonDb, userDb } from "../support/supabase";
import { payment, settle } from "../support/premium";

const START = 10_000;

interface Sale {
  id: string;
  title: string;
  seller: TestUser;
  /** In order: b1 (highest), b2, b3; b4 isn't eligible. */
  b1: TestUser;
  b2: TestUser;
  b3: TestUser;
  b4: TestUser;
}

/**
 * A live auction with a reserve nobody reaches: b4 10,000, b3 10,500, b2 11,000, b3 11,500,
 * b1 12,000. Then it ends: reserve not met, the window opens. The top 3 distinct bidders by
 * their own highest bid are b1 (12,000), b3 (11,500) and b2 (11,000).
 */
async function reserveNotMet(): Promise<Sale> {
  const seller = await createUser({ role: "seller" });
  const a = await createAuction({ seller, startingBid: START, minIncrement: 500, reserve: 50_000, endsAt: iso(2 * HOUR) });
  const [b1, b2, b3, b4] = await Promise.all([readyBidder(a.id), readyBidder(a.id), readyBidder(a.id), readyBidder(a.id)]);
  for (const [who, amount] of [[b4, 10_000], [b3, 10_500], [b2, 11_000], [b3, 11_500], [b1, 12_000]] as const) {
    expect((await bid(who, a.id, amount)).error).toBeNull();
  }
  await setAuction(a.id, { ends_at: iso(-1000) });
  await expect
    .poll(async () => {
      await runJob("advance_auction_states");
      return (await getAuction<{ status: string }>(a.id)).status;
    })
    .toBe("reserve_not_met");
  return { id: a.id, title: a.title, seller, b1, b2, b3, b4 };
}

const as = (u: TestUser) => userDb(u.email);
async function turns(id: string) {
  const { data } = await service().from("post_auction_turns").select("bidder_id, position, highest_bid, status").eq("auction_id", id).order("position");
  return data ?? [];
}
async function offerRpc(db: SupabaseClient, auctionId: string, amount: number) {
  return db.rpc("post_auction_offer", { p_auction_id: auctionId, p_amount: amount });
}
/** The buyer's card hold, as Stripe has it after the auction ended: released (canceled), its card kept. */
async function releasedHold(user: TestUser, auctionId: string, card: "ok" | "authreq") {
  const pi = `pi_e2e_expired_${card}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  await service().from("bid_holds").update({ stripe_payment_intent_id: pi, status: "released" }).eq("auction_id", auctionId).eq("user_id", user.id);
  await service().from("profiles").update({ stripe_customer_id: `cus_e2e${user.id.replace(/-/g, "")}` }).eq("id", user.id);
}

test.describe("sale after the auction", () => {
  test.skip(({ isMobile }) => isMobile, "database and desktop flows; the phone layout is in the a11y suite");

  test("the window opens only for reserve not met with bids: 7 days from the end, the top 3 distinct bidders in order", async () => {
    const s = await reserveNotMet();
    const a = await getAuction<{ ends_at: string; post_auction_until: string }>(s.id);
    expect(Date.parse(a.post_auction_until) - Date.parse(a.ends_at)).toBe(7 * DAY);
    expect(await turns(s.id)).toEqual([
      { bidder_id: s.b1.id, position: 1, highest_bid: 12_000, status: "active" },
      { bidder_id: s.b3.id, position: 2, highest_bid: 11_500, status: "waiting" },
      { bidder_id: s.b2.id, position: 3, highest_bid: 11_000, status: "waiting" },
    ]);
    expect(await notificationsFor(s.seller, "post_auction_opened")).toHaveLength(1);
    expect(await notificationsFor(s.b1, "post_auction_opened")).toHaveLength(1);
    expect(await notificationsFor(s.b3, "post_auction_opened")).toHaveLength(0);

    // No window: ended without bids, a demo listing, a withdrawn auction.
    const seller = await createUser({ role: "seller" });
    const none = await createAuction({ seller, reserve: 50_000, endsAt: iso(-1000) });
    const demo = await createAuction({ seller, reserve: 50_000, endsAt: iso(2 * HOUR), isDemo: true });
    await service().from("auctions").update({ status: "reserve_not_met", bid_count: 1, current_bid: START }).eq("id", demo.id);
    await runJob("advance_auction_states");
    for (const id of [none.id, demo.id]) {
      expect((await getAuction<{ post_auction_until: string | null }>(id)).post_auction_until).toBeNull();
      expect(await turns(id)).toEqual([]);
    }
  });

  test("turn order, RLS and price rules: only the bidder in turn sees and acts; a counter replaces the open offer; the seller moves on only after a decline", async () => {
    const s = await reserveNotMet();
    const [seller, b1, b2, b3, b4] = await Promise.all([as(s.seller), as(s.b1), as(s.b2), as(s.b3), as(s.b4)]);

    // RLS: the seller sees every turn; b1 only their own; waiting and ineligible bidders nothing.
    expect((await seller.from("post_auction_turns").select("bidder_id").eq("auction_id", s.id)).data).toHaveLength(3);
    expect((await b1.from("post_auction_turns").select("bidder_id").eq("auction_id", s.id)).data).toEqual([{ bidder_id: s.b1.id }]);
    for (const db of [b2, b3, b4]) expect((await db.from("post_auction_turns").select("bidder_id").eq("auction_id", s.id)).data).toEqual([]);
    expect((await anonDb().from("post_auction_turns").select("bidder_id").eq("auction_id", s.id)).error).not.toBeNull();
    // Bidders not in turn can't act; nobody writes the tables directly.
    expect((await offerRpc(b3, s.id, 20_000)).error?.message).toBe("NOT_YOUR_TURN");
    expect((await b3.rpc("post_auction_decline", { p_auction_id: s.id })).error?.message).toBe("NOT_YOUR_TURN");
    expect((await b1.from("post_auction_offers").insert({ auction_id: s.id, bidder_id: s.b1.id, from_user_id: s.b1.id, to_user_id: s.seller.id, amount: 99_000, expires_at: iso(DAY) })).error).not.toBeNull();

    // Price rule: at least b1's own highest bid, whole euros.
    expect((await offerRpc(seller, s.id, 11_999)).error?.message).toBe("TOO_LOW");
    expect((await offerRpc(seller, s.id, 15_000)).error).toBeNull();
    expect((await offerRpc(seller, s.id, 14_000)).error?.message).toBe("OFFER_WAITING");
    expect((await seller.rpc("post_auction_next_bidder", { p_auction_id: s.id })).error?.message).toBe("TURN_ACTIVE");
    // b1 counters: the seller's offer is replaced.
    expect((await offerRpc(b1, s.id, 13_000)).error).toBeNull();
    const { data: offers } = await seller.from("post_auction_offers").select("amount, status, from_user_id").eq("auction_id", s.id).order("created_at");
    expect(offers).toEqual([
      { amount: 15_000, status: "countered", from_user_id: s.seller.id },
      { amount: 13_000, status: "open", from_user_id: s.b1.id },
    ]);
    expect((await b1.from("post_auction_offers").select("amount").eq("auction_id", s.id)).data).toHaveLength(2);
    expect((await b3.from("post_auction_offers").select("amount").eq("auction_id", s.id)).data).toEqual([]);
    await expect.poll(async () => (await notificationsFor(s.seller, "post_auction_offer")).length).toBe(1);

    // b1 declines the car: the seller may move on, to b3 (the next by highest bid).
    expect((await b1.rpc("post_auction_decline", { p_auction_id: s.id })).error).toBeNull();
    expect((await offerRpc(b1, s.id, 14_000)).error?.message).toBe("NOT_YOUR_TURN");
    const { data: next, error } = await seller.rpc("post_auction_next_bidder", { p_auction_id: s.id });
    expect(error).toBeNull();
    expect(next).toBe(s.b3.id);
    expect((await turns(s.id)).map((t) => t.status)).toEqual(["declined", "active", "waiting"]);
    await expect.poll(async () => (await notificationsFor(s.b3, "post_auction_turn")).length).toBe(1);
    // b3 now sees their turn; b3's floor is their own highest bid (11,500), not b1's.
    expect((await b3.from("post_auction_turns").select("status").eq("auction_id", s.id)).data).toEqual([{ status: "active" }]);
    expect((await offerRpc(seller, s.id, 11_400)).error?.message).toBe("TOO_LOW");
    expect((await offerRpc(seller, s.id, 11_500)).error).toBeNull();
    // b1's turn never comes back.
    expect((await offerRpc(b1, s.id, 20_000)).error?.message).toBe("NOT_YOUR_TURN");
  });

  test("the cron function: a reminder 6 hours before expiry, an offer to the bidder expiring ends their turn, the window closes after 7 days; at most 6 offers", async () => {
    const s = await reserveNotMet();
    const [seller, b1, b3] = await Promise.all([as(s.seller), as(s.b1), as(s.b3)]);
    const { data: offerId } = await offerRpc(seller, s.id, 12_000);
    await service().from("post_auction_offers").update({ expires_at: iso(5 * HOUR) }).eq("id", offerId as string);
    await runJob("post_auction_tick");
    await expect.poll(async () => (await notificationsFor(s.b1, "post_auction_expiring")).length).toBe(1);
    await service().from("post_auction_offers").update({ expires_at: iso(-1000) }).eq("id", offerId as string);
    await runJob("post_auction_tick");
    expect((await turns(s.id))[0]!.status).toBe("lapsed");
    await expect.poll(async () => (await notificationsFor(s.seller, "post_auction_turn_ended")).length).toBe(1);
    expect((await offerRpc(b1, s.id, 13_000)).error?.message).toBe("NOT_YOUR_TURN");

    // The next bidder: six offers at most, then the turn is spent.
    expect((await seller.rpc("post_auction_next_bidder", { p_auction_id: s.id })).error).toBeNull();
    for (let i = 0; i < 3; i++) {
      expect((await offerRpc(seller, s.id, 20_000 - i * 1000)).error).toBeNull();
      expect((await offerRpc(b3, s.id, 12_000 + i * 500)).error).toBeNull();
    }
    expect((await offerRpc(seller, s.id, 16_000)).error?.message).toBe("MAX_OFFERS");

    // The window ends: closed, the bidder in turn and the seller told.
    await setAuction(s.id, { post_auction_until: iso(-1000) });
    await runJob("post_auction_tick");
    expect(await getAuction<{ post_auction_close_reason: string; status: string }>(s.id)).toMatchObject({ post_auction_close_reason: "expired", status: "reserve_not_met" });
    await expect.poll(async () => (await notificationsFor(s.b3, "post_auction_closed")).length).toBe(1);
    expect((await offerRpc(seller, s.id, 15_000)).error?.message).toBe("WINDOW_CLOSED");
  });

  test("accepting is atomic: sold after the auction at the agreed price, one payment on it; the premium is charged off-session; the public page says so", async ({ page, browser, request }) => {
    const s = await reserveNotMet();
    await releasedHold(s.b1, s.id, "ok");
    const [seller, b1] = await Promise.all([as(s.seller), as(s.b1)]);
    const { data: offerId } = await offerRpc(seller, s.id, 14_000);
    expect((await seller.rpc("post_auction_accept", { p_offer_id: offerId })).error?.message).toBe("NOT_FOR_YOU");
    const { data: paymentId, error } = await b1.rpc("post_auction_accept", { p_offer_id: offerId });
    expect(error).toBeNull();

    expect(await getAuction(s.id)).toMatchObject({
      status: "sold",
      sold_via: "post_auction",
      final_price: 14_000,
      buyer_id: s.b1.id,
      current_bid: 12_000, // the auction's own high bid is kept
      post_auction_close_reason: "sold",
    });
    const { data: payments } = await service().from("buyer_payments").select("id, winner_id, winning_bid, premium_amount, post_auction_offer_id").eq("auction_id", s.id);
    expect(payments).toEqual([{ id: paymentId, winner_id: s.b1.id, winning_bid: 14_000, premium_amount: 700, post_auction_offer_id: offerId }]);
    expect((await turns(s.id)).map((t) => t.status)).toEqual(["won", "waiting", "waiting"]);
    expect(await notificationsFor(s.b1, "auction_won")).toHaveLength(0);

    // The full premium off-session to the card used for bidding (the hold was released).
    await settle(request);
    expect(await payment(paymentId as string)).toMatchObject({ status: "paid", captured_from_hold: 0 });

    // Signed out: "Sold after the auction", no amount. Signed in: with the agreed price.
    const res = await page.goto(`/auctions/${s.id}`);
    expect((await res!.text()).includes("14,000")).toBe(false);
    await expect(page.locator("#bid")).toContainText("Sold after the auction");
    await expect(page.locator("[data-post-auction]")).toHaveCount(0);
    const member = await browser.newContext();
    await signIn(member, await createUser());
    const memberPage = await member.newPage();
    await memberPage.goto(`/auctions/${s.id}`);
    await expect(memberPage.locator("#bid")).toContainText("Sold after the auction for");
    await expect(memberPage.locator("#bid")).toContainText("€14,000");
    await member.close();
  });

  test("a card that needs confirming: the existing Complete payment flow (action_required)", async ({ request }) => {
    const s = await reserveNotMet();
    await releasedHold(s.b1, s.id, "authreq");
    const { data: offerId } = await offerRpc(await as(s.seller), s.id, 12_500);
    const { data: paymentId } = await (await as(s.b1)).rpc("post_auction_accept", { p_offer_id: offerId });
    await settle(request);
    expect(await payment(paymentId as string)).toMatchObject({ status: "action_required" });
    await expect.poll(async () => (await notificationsFor(s.b1, "premium_due")).length).toBe(1);
  });

  test("no saved card: 48 hours to add one; if not, the sale lapses and the seller continues with the next bidder", async ({ request }) => {
    const s = await reserveNotMet();
    // b1's hold was removed and no card is saved.
    await service().from("bid_holds").delete().eq("auction_id", s.id).eq("user_id", s.b1.id);
    await service().from("profiles").update({ stripe_customer_id: null }).eq("id", s.b1.id);
    const { data: offerId } = await offerRpc(await as(s.seller), s.id, 12_000);
    const { data: paymentId } = await (await as(s.b1)).rpc("post_auction_accept", { p_offer_id: offerId });
    await settle(request);
    const p = await payment(paymentId as string);
    expect(p).toMatchObject({ status: "action_required", failure_reason: "Add a card to complete the purchase." });
    const hoursLeft = (Date.parse(p.due_at as string) - Date.now()) / 3_600_000;
    expect(hoursLeft).toBeGreaterThan(47);
    expect(hoursLeft).toBeLessThanOrEqual(48);
    await expect.poll(async () => (await notificationsFor(s.b1, "premium_due")).map((n) => n.data?.add_card)).toEqual([true]);

    // 48 hours pass without a card.
    await service().from("buyer_payments").update({ due_at: iso(-1000) }).eq("id", paymentId as string);
    await settle(request);
    expect(await payment(paymentId as string)).toMatchObject({ status: "cancelled" });
    expect(await getAuction(s.id)).toMatchObject({ status: "reserve_not_met", sold_via: null, final_price: null, buyer_id: null, post_auction_closed_at: null });
    expect((await turns(s.id)).map((t) => t.status)).toEqual(["lapsed", "waiting", "waiting"]);
    const { data: blocked } = await service().from("profiles").select("bidding_blocked_at").eq("id", s.b1.id).single();
    expect(blocked!.bidding_blocked_at).toBeNull();
    // The seller continues with the next bidder.
    const { data: next } = await (await as(s.seller)).rpc("post_auction_next_bidder", { p_auction_id: s.id });
    expect(next).toBe(s.b3.id);
  });

  test("withdrawing the listing or listing the same VIN again closes the window and tells the bidder in turn", async () => {
    const s = await reserveNotMet();
    await setAuction(s.id, { status: "withdrawn" });
    expect((await getAuction<{ post_auction_close_reason: string }>(s.id)).post_auction_close_reason).toBe("withdrawn");
    await expect.poll(async () => (await notificationsFor(s.b1, "post_auction_closed")).length).toBe(1);

    const t = await reserveNotMet();
    const { vin } = await getAuction<{ vin: string }>(t.id);
    await createAuction({ seller: t.seller, status: "draft", vin });
    expect((await getAuction<{ post_auction_close_reason: string }>(t.id)).post_auction_close_reason).toBe("relisted");
  });

  test("in the browser: the seller makes an offer; the bidder in turn sees the price, premium and total, and accepts (binding)", async ({ page, browser }) => {
    const s = await reserveNotMet();
    await releasedHold(s.b1, s.id, "ok");

    // The seller, on the auction page.
    const sellerContext = await browser.newContext();
    await signIn(sellerContext, s.seller);
    const sp = await sellerContext.newPage();
    await sp.goto(`/auctions/${s.id}`);
    const sellerPanel = sp.getByRole("region", { name: "Reserve not met: you can still agree a sale" });
    await expect(sellerPanel).toContainText("During these 7 days, selling or buying this car outside Biddr between you isn't allowed.");
    await expect(sellerPanel).toContainText(`In turn now: ${s.b1.username}, highest bid €12,000.`);
    await expect(sellerPanel.getByRole("listitem").filter({ hasText: s.b3.username! })).toContainText("Still eligible");
    await expectAccessible(sp, "Sale after the auction, seller");
    const amount = sellerPanel.getByLabel(/Your offer \(whole euros, at least €12,000\)/);
    await amount.fill("13000");
    await sellerPanel.getByRole("button", { name: "Make offer" }).click();
    await expect(sellerPanel).toContainText("Your offer of €13,000 is open until");
    await sellerContext.close();

    // The bidder in turn.
    await signIn(page.context(), s.b1);
    await page.goto(`/auctions/${s.id}`);
    const panel = page.getByRole("region", { name: "The seller can agree a sale with you" });
    await expect(panel).toContainText("The seller offers €13,000");
    await panel.getByRole("button", { name: "Accept" }).click();
    const dialog = page.getByRole("dialog", { name: "Accept €13,000?" });
    await expect(dialog).toContainText("€650"); // 5% of €13,000
    await expect(dialog).toContainText("€13,650");
    await expect(dialog).toContainText("Accepting is binding");
    await expectAccessible(page, "Accept dialog");
    await dialog.getByRole("button", { name: "Accept, binding" }).click();
    await expect(page.getByRole("region", { name: "Sold after the auction" })).toContainText("You bought this car after the auction for €13,000");
    expect(await getAuction(s.id)).toMatchObject({ status: "sold", sold_via: "post_auction", final_price: 13_000 });
    await expect.poll(async () => (await notificationsFor(s.seller, "post_auction_accepted")).length).toBe(1);
  });
});
