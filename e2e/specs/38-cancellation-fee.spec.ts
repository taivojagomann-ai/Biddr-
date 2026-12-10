// Area 38: seller cancellation fee (Terms and Conditions section 5.6, migration 0047).
// - The fee is the buyer fee on the final or highest bid, at least 350; 350 with no bids.
// - One open case per auction.
// - An invoiced fee that is past due blocks bidding (FEE_BLOCKED) and listing; paying lifts it.
// - The daily job sends a reminder on day 7 and an overdue notice from day 15, once each.
// - The seller sees the fee on My listings and /sell.
import { test, expect, signIn } from "../support/fixtures";
import { createAuction, createUser, DAY, iso, notificationsFor, premiumOf, readyBidder, bid, service, setAuction } from "../support/factory";
import { APP_URL, CRON_SECRET } from "../support/env";
import { userDb } from "../support/supabase";

test.skip(({ isMobile }) => isMobile, "server checks");

const db = () => service();

async function feeFor(auctionId: string) {
  const { data, error } = await db().rpc("cancellation_fee_for", { p_auction: auctionId });
  expect(error).toBeNull();
  return data as { basis_bid: number | null; fee: number };
}

async function openCase(sellerId: string, auctionId: string, o: { status?: string; invoicedDaysAgo?: number } = {}) {
  const invoicedAt = o.invoicedDaysAgo !== undefined ? iso(-o.invoicedDaysAgo * DAY) : null;
  const { data, error } = await db()
    .from("cancellation_cases")
    .insert({
      seller_id: sellerId,
      auction_id: auctionId,
      reason: "withdrawn_active",
      status: o.status ?? "invoiced",
      fee_eur: 350,
      invoiced_at: invoicedAt,
      due_at: invoicedAt ? new Date(Date.parse(invoicedAt) + 14 * DAY).toISOString() : null,
    })
    .select("id")
    .single<{ id: string }>();
  expect(error).toBeNull();
  return data!.id;
}

const runJob = () => fetch(`${APP_URL}/api/cancellations/process`, { headers: { authorization: `Bearer ${CRON_SECRET}` } });

test.describe("the fee", () => {
  test("350 with no bids, otherwise the buyer fee on the highest bid, at least 350", async () => {
    const seller = await createUser({ role: "seller" });
    const none = await createAuction({ seller, status: "live", startingBid: 5_000 });
    expect(await feeFor(none.id)).toEqual({ basis_bid: null, fee: 350 });

    const small = await createAuction({ seller, status: "live", startingBid: 5_000 });
    const b1 = await readyBidder(small.id);
    expect((await bid(b1, small.id, 5_000)).error).toBeNull();
    expect((await feeFor(small.id)).fee).toBe(350);

    const big = await createAuction({ seller, status: "live", startingBid: 20_000 });
    const b2 = await readyBidder(big.id);
    expect((await bid(b2, big.id, 20_000)).error).toBeNull();
    expect(await feeFor(big.id)).toEqual({ basis_bid: 20_000, fee: premiumOf(20_000) });
  });

  test("an auction has one open case; a removed one can be opened again", async () => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, status: "withdrawn" });
    const first = await openCase(seller.id, a.id, { status: "draft" });
    const second = await db().from("cancellation_cases").insert({ seller_id: seller.id, auction_id: a.id, reason: "other", fee_eur: 350 });
    expect(second.error).not.toBeNull();
    await db().from("cancellation_cases").update({ status: "cancelled" }).eq("id", first);
    const again = await db().from("cancellation_cases").insert({ seller_id: seller.id, auction_id: a.id, reason: "other", fee_eur: 350 });
    expect(again.error).toBeNull();
  });

  test("the fee can't be under 350", async () => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, status: "withdrawn" });
    const r = await db().from("cancellation_cases").insert({ seller_id: seller.id, auction_id: a.id, reason: "other", fee_eur: 349 });
    expect(r.error).not.toBeNull();
  });
});

test.describe("the block", () => {
  test("an overdue invoice blocks bidding; before the due date and after payment it doesn't", async () => {
    const seller = await createUser({ role: "seller" });
    const target = await createAuction({ seller, status: "live", startingBid: 5_000 });
    const member = await readyBidder(target.id);
    const old = await createAuction({ seller: member, status: "withdrawn" });
    const caseId = await openCase(member.id, old.id, { invoicedDaysAgo: 3 });
    const client = await userDb(member.email);

    expect((await db().rpc("seller_fee_blocked", { p_user: member.id })).data).toBe(false);

    await db().from("cancellation_cases").update({ invoiced_at: iso(-20 * DAY), due_at: iso(-6 * DAY) }).eq("id", caseId);
    expect((await db().rpc("seller_fee_blocked", { p_user: member.id })).data).toBe(true);
    const refused = await client.rpc("place_bid", { p_auction_id: target.id, p_amount: 5_000 });
    expect(refused.error?.message).toBe("FEE_BLOCKED");

    await db().from("cancellation_cases").update({ status: "paid", paid_at: iso(0) }).eq("id", caseId);
    expect((await db().rpc("seller_fee_blocked", { p_user: member.id })).data).toBe(false);
    expect((await bid(member, target.id, 5_000)).error).toBeNull();
  });

  test("a draft or a waived case blocks nothing", async () => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, status: "withdrawn" });
    const id = await openCase(seller.id, a.id, { status: "draft" });
    expect((await db().rpc("seller_fee_blocked", { p_user: seller.id })).data).toBe(false);
    await db().from("cancellation_cases").update({ status: "waived" }).eq("id", id);
    expect((await db().rpc("seller_fee_blocked", { p_user: seller.id })).data).toBe(false);
  });
});

test.describe("the daily job", () => {
  test("rejects a caller without the secret", async () => {
    const res = await fetch(`${APP_URL}/api/cancellations/process`);
    expect(res.status).toBe(401);
  });

  test("a reminder on day 7 and an overdue notice from day 15, once each", async () => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, status: "withdrawn" });
    const id = await openCase(seller.id, a.id, { invoicedDaysAgo: 3 });

    await runJob();
    expect(await notificationsFor(seller, "cancellation_fee_reminder")).toHaveLength(0);

    await db().from("cancellation_cases").update({ invoiced_at: iso(-8 * DAY), due_at: iso(6 * DAY) }).eq("id", id);
    expect((await runJob()).status).toBe(200);
    await runJob();
    expect(await notificationsFor(seller, "cancellation_fee_reminder")).toHaveLength(1);
    expect(await notificationsFor(seller, "cancellation_fee_overdue")).toHaveLength(0);

    await db().from("cancellation_cases").update({ invoiced_at: iso(-16 * DAY), due_at: iso(-2 * DAY) }).eq("id", id);
    await runJob();
    await runJob();
    expect(await notificationsFor(seller, "cancellation_fee_overdue")).toHaveLength(1);
    expect(await notificationsFor(seller, "cancellation_fee_reminder")).toHaveLength(1);
  });
});

test.describe("what the seller sees", () => {
  test("the fee on My listings, and /sell says it is blocked once overdue", async ({ page, context }) => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, status: "withdrawn" });
    await setAuction(a.id, { title: "Withdrawn test car" });
    await openCase(seller.id, a.id, { invoicedDaysAgo: 3 });
    await signIn(context, seller);

    await page.goto("/account/listings");
    const notice = page.locator("[data-fee-notice]");
    await expect(notice).toContainText("unpaid cancellation fee");
    await expect(notice).toContainText("€350");
    await page.goto("/sell");
    await expect(page.getByRole("heading", { name: "Sell your car" })).toBeVisible();
    await expect(page.locator("[data-fee-notice]")).toHaveCount(0);

    await db().from("cancellation_cases").update({ invoiced_at: iso(-20 * DAY), due_at: iso(-6 * DAY) }).eq("seller_id", seller.id);
    await page.goto("/sell");
    await expect(page.locator("[data-fee-notice]")).toContainText("overdue");
  });
});
