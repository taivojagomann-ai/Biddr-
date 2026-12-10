// Area 40: auction integrity (Terms and Conditions section 13, migration 0049) and ranking (section 12).
// - An admin cancels a bid on a live auction with a reason; the high bid, leader and count are worked out again.
// - A finished auction's result can be declared void; the buyer fee must not have been paid.
// - Payment for a Featured listing doesn't change its place in the default list or in search results.
import { test, expect, signIn } from "../support/fixtures";
import { bid, createAuction, createUser, DAY, getAuction, iso, notificationsFor, readyBidder, service, setAuction } from "../support/factory";
import { settle, soldAuction } from "../support/premium";
import { userDb } from "../support/supabase";

test.describe("cancelling a bid", () => {
  test.skip(({ isMobile }) => isMobile, "admin desktop");

  test("the high bid goes back to the one before; the bidder is told; the bid is kept in the audit table", async ({ page, context, seed }) => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, status: "live", startingBid: 5_000, minIncrement: 250 });
    const first = await readyBidder(a.id);
    const second = await readyBidder(a.id);
    expect((await bid(first, a.id, 5_000)).error).toBeNull();
    expect((await bid(second, a.id, 6_000)).error).toBeNull();
    expect(await getAuction(a.id)).toMatchObject({ current_bid: 6_000, bid_count: 2, leading_bidder_id: second.id });

    await signIn(context, seed.admin);
    await page.goto(`/admin/auctions/${a.id}`);
    const bids = page.locator("#bids");
    await bids.getByRole("button", { name: /Cancel this bid of .*6,000/ }).click();
    await bids.getByRole("button", { name: "Cancel the bid and tell the bidder" }).click();
    await expect(bids.getByRole("alert").getByText("Choose a reason.")).toBeVisible();
    await bids.getByLabel("Reason (Terms section 13)").selectOption("manipulation_or_fraud");
    await bids.getByLabel("Message (the people affected see it)").fill("This bid came from an account linked to the seller.");
    await bids.getByRole("button", { name: "Cancel the bid and tell the bidder" }).click();
    await expect(bids.getByText(/Bid cancelled \(it was the high bid\)/)).toBeVisible();

    expect(await getAuction(a.id)).toMatchObject({ current_bid: 5_000, bid_count: 1, leading_bidder_id: first.id });
    const { data: voided } = await service().from("voided_bids").select("amount, reason, was_leading, bidder_id").eq("auction_id", a.id);
    expect(voided).toEqual([{ amount: 6_000, reason: "manipulation_or_fraud", was_leading: true, bidder_id: second.id }]);
    const history = await (await userDb(first.email)).rpc("get_bid_history", { p_auction_id: a.id });
    expect((history.data as { amount: number }[]).map((b) => b.amount)).toEqual([5_000]);
    const told = await notificationsFor(second, "bid_cancelled");
    expect(told).toHaveLength(1);
    expect(told[0]!.data).toMatchObject({ amount: 6_000, reason: "manipulation_or_fraud" });
    const { data: log } = await service().from("admin_actions").select("action").eq("auction_id", a.id);
    expect(log).toEqual(expect.arrayContaining([expect.objectContaining({ action: "bid.cancel" })]));

    // The cancelled bidder may bid again (they are no longer the leader).
    expect((await bid(second, a.id, 5_250)).error).toBeNull();
  });

  test("cancelling the only bid leaves an auction without bids; a finished auction refuses", async () => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, status: "live", startingBid: 5_000 });
    const one = await readyBidder(a.id);
    expect((await bid(one, a.id, 5_000)).error).toBeNull();
    const { data: row } = await service().from("bids").select("id").eq("auction_id", a.id).single<{ id: string }>();
    const admin = await service().from("profiles").select("id").limit(1).single<{ id: string }>();
    const done = await service().rpc("admin_cancel_bid", { p_bid: row!.id, p_reason: "technical_error", p_note: "Test", p_admin: admin.data!.id });
    expect(done.error).toBeNull();
    expect(await getAuction(a.id)).toMatchObject({ current_bid: null, bid_count: 0, leading_bidder_id: null, reserve_met: false });

    const b = await createAuction({ seller, status: "live", startingBid: 5_000 });
    const two = await readyBidder(b.id);
    expect((await bid(two, b.id, 5_000)).error).toBeNull();
    await setAuction(b.id, { status: "ended" });
    const { data: row2 } = await service().from("bids").select("id").eq("auction_id", b.id).single<{ id: string }>();
    const refused = await service().rpc("admin_cancel_bid", { p_bid: row2!.id, p_reason: "technical_error", p_note: "Test", p_admin: admin.data!.id });
    expect(refused.error?.message).toBe("AUCTION_NOT_LIVE");
  });

  test("nobody but the service role can call it", async () => {
    const user = await createUser({ verifiedBidder: true });
    const r = await (await userDb(user.email)).rpc("admin_cancel_bid", { p_bid: "00000000-0000-0000-0000-000000000000", p_reason: "technical_error", p_note: "Test", p_admin: user.id });
    expect(r.error).not.toBeNull();
  });
});

test.describe("declaring a result void", () => {
  test.skip(({ isMobile }) => isMobile, "admin desktop");

  test("the auction is withdrawn, the open payment cancelled, everyone told, and a new draft made", async ({ page, context, seed }) => {
    const s = await soldAuction(5_000, "declined");
    await signIn(context, seed.admin);
    await page.goto(`/admin/auctions/${s.auctionId}`);
    const box = page.locator("[data-void-result]");
    await box.getByLabel("Reason (Terms section 13)").selectOption("listing_error");
    await box.getByLabel("Message (the people affected see it)").fill("The listing gave the wrong mileage.");
    await box.getByLabel("Also create a new draft from this listing, to review and schedule again").check();
    await box.getByRole("button", { name: "Declare the result void" }).click();
    await expect(box.getByText(/Result declared void/)).toBeVisible();

    expect(await getAuction(s.auctionId)).toMatchObject({ status: "withdrawn", result_void_reason: "listing_error" });
    await expect.poll(async () => (await service().from("buyer_payments").select("status").eq("id", s.paymentId).single()).data?.status).toBe("cancelled");
    expect(await notificationsFor(s.seller, "result_voided")).toHaveLength(1);
    expect(await notificationsFor(s.winner, "result_voided")).toHaveLength(1);
    const { data: drafts } = await service().from("auctions").select("id, status").eq("relisted_from", s.auctionId);
    expect(drafts).toEqual([expect.objectContaining({ status: "draft" })]);
    const { data: log } = await service().from("admin_actions").select("action").eq("auction_id", s.auctionId);
    expect(log).toEqual(expect.arrayContaining([expect.objectContaining({ action: "result.void" })]));
  });

  test("once the buyer fee is paid it refuses and says what to do", async ({ page, context, seed, request }) => {
    const s = await soldAuction(5_000, "ok");
    await settle(request);
    await signIn(context, seed.admin);
    await page.goto(`/admin/auctions/${s.auctionId}`);
    const box = page.locator("[data-void-result]");
    await box.getByLabel("Reason (Terms section 13)").selectOption("technical_error");
    await box.getByLabel("Message (the people affected see it)").fill("A technical error affected the bidding.");
    await box.getByRole("button", { name: "Declare the result void" }).click();
    await expect(box.getByText(/already paid the buyer fee/)).toBeVisible();
    expect((await getAuction<{ status: string }>(s.auctionId)).status).toBe("sold");
  });
});

test.describe("ranking (Terms section 12)", () => {
  test("a premium seat doesn't move a listing in the default list or in search", async ({ page }) => {
    const seller = await createUser({ role: "seller" });
    const make = `Rankmark${Date.now().toString(36)}`;
    const sooner = await createAuction({ seller, make, model: "Alpha", endsAt: iso(2 * DAY) });
    const later = await createAuction({ seller, make, model: "Beta", endsAt: iso(5 * DAY) });
    // The later car buys a seat: it is featured, but ranks where its end time puts it.
    await setAuction(later.id, { premium_seat_until: iso(6 * DAY), premium_seat_source: "paid" });

    await page.goto(`/?q=${make}`);
    // A search has no carousel: the results are the cards, in the order shown.
    await expect(page.locator(`main a[href="/auctions/${sooner.id}"]`).first()).toBeVisible();
    const hrefs = await page.locator('main a[href^="/auctions/"]').evaluateAll((els) => els.map((e) => e.getAttribute("href")));
    const seen = hrefs.filter((h, i) => hrefs.indexOf(h) === i && [`/auctions/${sooner.id}`, `/auctions/${later.id}`].includes(h!));
    expect(seen).toEqual([`/auctions/${sooner.id}`, `/auctions/${later.id}`]);

    const rpc = await service().rpc("search_auctions", { p_query: make, p_tab: "live", p_country: null, p_condition: null, p_limit: 10, p_offset: 0 });
    expect((rpc.data as { id: string }[]).map((r) => r.id)).toEqual([sooner.id, later.id]);
  });
});
