// Area 43: reasons and notices for admin decisions (Terms and Conditions sections 3, 12 and 13, migration 0051).
// - Pause and resume a live auction: no bids while paused, the bid box says "Auction paused", the end moves
//   forward by the pause (at least 15 minutes left after resuming), the seller and bidders are told.
// - Extend and withdraw need a reason; the seller and bidders get a statement of reasons.
// - Business Sellers: 30 days' notice only when an existing checked account is ended; suspension and rejection are immediate.
// - A void result reads "Result void", not "Withdrawn", on the public page.
import { test, expect, signIn } from "../support/fixtures";
import { bid, createAuction, createBusinessProfile, createUser, getAuction, iso, notificationsFor, readyBidder, runJob, service, setAuction } from "../support/factory";
import { soldAuction } from "../support/premium";
import { latestEmail } from "../support/mail";
import { APP_URL, CRON_SECRET } from "../support/env";

const CHALLENGE = "You can challenge this decision within 6 months by replying to this email or contacting support@biddr.org.";

async function chooseReason(scope: import("@playwright/test").Locator, category: string, message?: string) {
  await scope.getByLabel("Reason", { exact: true }).selectOption(category);
  if (message) await scope.getByLabel(/^Message/).fill(message);
}

test.describe("pausing an auction", () => {
  test.skip(({ isMobile }) => isMobile, "admin desktop");

  test("no bids while paused, the bid box says so, resuming moves the end forward and tells everyone", async ({ page, context, seed }) => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, status: "live", startingBid: 5_000, minIncrement: 250 });
    const first = await readyBidder(a.id);
    expect((await bid(first, a.id, 5_000)).error).toBeNull();
    const before = (await getAuction<{ ends_at: string }>(a.id)).ends_at;

    await signIn(context, seed.admin);
    await page.goto(`/admin/auctions/${a.id}`);
    await page.getByRole("button", { name: "Pause auction", exact: true }).click();
    const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog")).last();
    await expect(dialog.getByRole("button", { name: "Pause auction" })).toBeDisabled();
    await chooseReason(dialog, "technical_error", "The photo server was down.");
    await dialog.getByRole("button", { name: "Pause auction" }).click();
    await expect(page.getByText("Auction paused. No bids are accepted").first()).toBeVisible();

    expect(await getAuction(a.id)).toMatchObject({ status: "live", pause_category: "technical_error" });
    expect((await getAuction<{ paused_at: string | null }>(a.id)).paused_at).toBeTruthy();
    const second = await readyBidder(a.id);
    const refused = await bid(second, a.id, 5_250);
    expect(refused.error?.message).toBe("AUCTION_PAUSED");

    const sellerNotice = (await notificationsFor(seller, "admin_notice"))[0]!;
    expect(sellerNotice.data).toMatchObject({ kind: "auction_paused", category: "technical_error", audience: "subject" });
    const bidderNotice = (await notificationsFor(first, "admin_notice"))[0]!;
    expect(bidderNotice.data).toMatchObject({ kind: "auction_paused", audience: "bidder" });

    // The public page: the bid box says "Auction paused" and bidding is off.
    await page.context().clearCookies();
    await signIn(context, second);
    await page.goto(`/auctions/${a.id}`);
    const box = page.locator("#bid");
    await expect(box.locator("#bid-paused-note")).toContainText("Auction paused");
    await expect(box.getByRole("button", { name: "Bidding paused" })).toBeDisabled();

    // Resume: the end moves forward by the pause, and at least 15 minutes are left.
    await page.context().clearCookies();
    await signIn(context, seed.admin);
    await page.goto(`/admin/auctions/${a.id}`);
    await page.getByRole("button", { name: "Resume auction", exact: true }).click();
    await page.getByRole("alertdialog").or(page.getByRole("dialog")).last().getByRole("button", { name: "Resume auction" }).click();
    await expect(page.getByText("Auction resumed.").first()).toBeVisible();
    const after = await getAuction<{ ends_at: string; paused_at: string | null }>(a.id);
    expect(after.paused_at).toBeNull();
    expect(Date.parse(after.ends_at)).toBeGreaterThan(Date.parse(before));
    expect(Date.parse(after.ends_at) - Date.now()).toBeGreaterThan(14 * 60 * 1000);
    expect((await bid(second, a.id, 5_250)).error).toBeNull();
    await expect.poll(async () => (await notificationsFor(first, "admin_notice")).map((n) => n.data.kind)).toEqual(["auction_paused", "auction_resumed"]);
  });

  test("less than 15 minutes left when resumed: the end is 15 minutes after resuming", async () => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, status: "live", startingBid: 5_000 });
    await setAuction(a.id, { ends_at: iso(5 * 60 * 1000) });
    const paused = await service().rpc("admin_pause_auction", { p_auction: a.id, p_category: "other" });
    expect(paused.error).toBeNull();
    const resumed = await service().rpc("admin_resume_auction", { p_auction: a.id });
    expect(resumed.error).toBeNull();
    const row = await getAuction<{ ends_at: string }>(a.id);
    const left = Date.parse(row.ends_at) - Date.now();
    expect(left).toBeGreaterThan(14 * 60 * 1000);
    expect(left).toBeLessThan(16 * 60 * 1000);
  });

  test("a paused auction is not closed by the end-time job", async () => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, status: "live", startingBid: 5_000 });
    expect((await service().rpc("admin_pause_auction", { p_auction: a.id, p_category: "other" })).error).toBeNull();
    await setAuction(a.id, { ends_at: iso(-60 * 1000) });
    await runJob("advance_auction_states");
    expect((await getAuction<{ status: string }>(a.id)).status).toBe("live");
  });
});

test.describe("extending and withdrawing with a reason", () => {
  test.skip(({ isMobile }) => isMobile, "admin desktop");

  test("extend needs a reason; the seller and the bidders get a statement of reasons with the new end", async ({ page, context, seed }) => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, status: "live", startingBid: 5_000 });
    const bidder = await readyBidder(a.id);
    expect((await bid(bidder, a.id, 5_000)).error).toBeNull();

    await signIn(context, seed.admin);
    await page.goto(`/admin/auctions/${a.id}`);
    await page.getByRole("button", { name: "+1 hour", exact: true }).click();
    const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog")).last();
    await expect(dialog.getByRole("button", { name: "Extend" })).toBeDisabled();
    await chooseReason(dialog, "listing_error", "We fixed the mileage in the listing.");
    await dialog.getByRole("button", { name: "Extend" }).click();
    await expect(page.getByText(/The auction now ends/).first()).toBeVisible();

    const sellerNotice = (await notificationsFor(seller, "admin_notice"))[0]!;
    expect(sellerNotice.data).toMatchObject({ kind: "auction_extended", category: "listing_error", note: "We fixed the mileage in the listing." });
    expect((await notificationsFor(bidder, "admin_notice"))[0]!.data).toMatchObject({ kind: "auction_extended", audience: "bidder" });
    const { data: log } = await service().from("admin_actions").select("details").eq("auction_id", a.id).eq("action", "schedule.extend");
    expect(log?.[0]?.details).toMatchObject({ category: "listing_error" });
  });

  test("withdraw: the reason goes to the seller (with how to challenge it) and to every bidder", async ({ page, context, seed, request }) => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, status: "live", startingBid: 5_000 });
    const bidder = await readyBidder(a.id);
    expect((await bid(bidder, a.id, 5_000)).error).toBeNull();
    const since = new Date();

    await signIn(context, seed.admin);
    await page.goto(`/admin/auctions/${a.id}`);
    await page.getByRole("button", { name: "Withdraw auction", exact: true }).click();
    const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog")).last();
    await expect(dialog.getByRole("button", { name: "Withdraw and cancel bids" })).toBeDisabled();
    await chooseReason(dialog, "other");
    await expect(dialog.getByRole("button", { name: "Withdraw and cancel bids" })).toBeDisabled(); // "Other" needs a message
    await dialog.getByLabel(/^Message/).fill("The car was sold elsewhere.");
    await dialog.getByRole("button", { name: "Withdraw and cancel bids" }).click();
    await expect(page.getByText(/Auction withdrawn/).first()).toBeVisible();

    expect((await notificationsFor(seller, "admin_notice"))[0]!.data).toMatchObject({ kind: "auction_withdrawn", category: "other", audience: "subject" });
    expect((await notificationsFor(bidder, "admin_notice"))[0]!.data).toMatchObject({ kind: "auction_withdrawn", audience: "bidder" });
    await request.get(`${APP_URL}/api/email/send`, { headers: { authorization: `Bearer ${CRON_SECRET}` } });
    const mail = await latestEmail(seller.email, since);
    expect(mail.text).toContain("Reason: another reason, explained below.");
    expect(mail.text).toContain("The car was sold elsewhere.");
    expect(mail.text).toContain("A person at Biddr made this decision.");
    expect(mail.text).toContain(CHALLENGE);
  });
});

test.describe("Business Sellers", () => {
  test.skip(({ isMobile }) => isMobile, "admin desktop");

  test("30 days' notice when an existing checked account is ended; suspension and rejection are immediate", async ({ page, context, seed }) => {
    const ending = await createUser({ role: "seller" });
    await createBusinessProfile(ending, { companyName: "Ending Motors OÜ" });
    const suspended = await createUser({ role: "seller" });
    await createBusinessProfile(suspended, { companyName: "Suspended Motors OÜ" });
    const rejected = await createUser({ role: "seller" });
    await createBusinessProfile(rejected, { companyName: "Rejected Motors OÜ", status: "not_checked" });

    await signIn(context, seed.admin);
    await page.goto("/admin/users");

    // End account: 30 days' notice, the account keeps working until then.
    const endCard = page.locator(`#business-${ending.id}`);
    await endCard.getByRole("button", { name: "End account: Ending Motors OÜ" }).click();
    const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog")).last();
    await expect(dialog.getByText("The seller gets 30 days' notice")).toBeVisible();
    await chooseReason(dialog, "breach_of_terms", "Repeated misleading listings.");
    await dialog.getByRole("button", { name: "Give 30 days' notice" }).click();
    await expect.poll(async () => ((await service().from("business_profiles").select("terminates_at, status").eq("user_id", ending.id).single()).data as { terminates_at: string | null; status: string })?.terminates_at).not.toBeNull();
    const row = (await service().from("business_profiles").select("terminates_at, status").eq("user_id", ending.id).single()).data as { terminates_at: string; status: string };
    expect(row.status).toBe("checked");
    const days = (Date.parse(row.terminates_at) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);
    expect((await notificationsFor(ending, "admin_notice"))[0]!.data).toMatchObject({ kind: "business_terminated", immediate: false });

    // The daily job ends it once the notice has run out.
    await service().from("business_profiles").update({ terminates_at: iso(-60 * 1000) }).eq("user_id", ending.id);
    await service().rpc("business_terminate_due");
    expect((await service().from("business_profiles").select("status").eq("user_id", ending.id).single()).data).toMatchObject({ status: "terminated" });

    // Suspend: immediate.
    const susCard = page.locator(`#business-${suspended.id}`);
    await susCard.getByRole("button", { name: "Suspend: Suspended Motors OÜ" }).click();
    const d2 = page.getByRole("alertdialog").or(page.getByRole("dialog")).last();
    await chooseReason(d2, "manipulation_or_fraud", "Linked to a fake bidding ring.");
    await d2.getByRole("button", { name: "Suspend account" }).click();
    await expect.poll(async () => ((await service().from("business_profiles").select("status").eq("user_id", suspended.id).single()).data as { status: string }).status).toBe("suspended");
    expect((await notificationsFor(suspended, "admin_notice"))[0]!.data).toMatchObject({ kind: "business_suspended", category: "manipulation_or_fraud" });

    // Reject a new profile (needs changes): immediate, with the category in the notification.
    const rejCard = page.locator(`#business-${rejected.id}`);
    await rejCard.getByRole("button", { name: "Needs changes: Rejected Motors OÜ" }).click();
    const d3 = page.getByRole("alertdialog").or(page.getByRole("dialog")).last();
    await chooseReason(d3, "listing_error", "The registry code does not match the register.");
    await d3.getByRole("button", { name: "Send" }).click();
    await expect.poll(async () => ((await service().from("business_profiles").select("status").eq("user_id", rejected.id).single()).data as { status: string }).status).toBe("needs_changes");
    expect((await notificationsFor(rejected, "business_needs_changes"))[0]!.data).toMatchObject({ category: "listing_error" });
  });
});

test.describe("a void result", () => {
  test("reads \"Result void\", not \"Withdrawn\", on the public page", async ({ page }) => {
    const s = await soldAuction(5_000, "declined");
    await setAuction(s.auctionId, { status: "withdrawn", result_voided_at: new Date().toISOString(), result_void_reason: "listing_error" });
    await page.goto(`/auctions/${s.auctionId}`);
    await expect(page.getByText("Result void").first()).toBeAttached(); // the bid box is hidden on phones: the sticky bar shows it there
    await expect(page.getByText("Withdrawn", { exact: true })).toHaveCount(0);
  });
});
