// Area 42: closing an account (Terms and Conditions section 19, Privacy Policy 6 and 8, migration 0050).
// - Closing is refused with the reasons shown while there are open obligations.
// - Otherwise personal data is removed, the records that must be kept stay under "deleted_xxxxxx", sign-in stops.
// - Listings rejected for suspected fraud are kept 12 months, then a job removes them.
import { test, expect, signIn } from "../support/fixtures";
import { CRON_SECRET, APP_URL, PASSWORD } from "../support/env";
import { bid, createAuction, createUser, DAY, iso, readyBidder, service, setPrivate } from "../support/factory";
import { latestEmail } from "../support/mail";
import { soldAuction } from "../support/premium";
import { anonDb, userDb } from "../support/supabase";

async function blockers(userId: string): Promise<string[]> {
  const { data, error } = await service().rpc("account_closure_blockers", { p_user: userId });
  expect(error).toBeNull();
  return data as string[];
}

test.describe("closing is refused", () => {
  test("a live listing, a live bid, an unpaid buyer fee, an open transaction, a cancellation fee, a block and an admin account", async () => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, status: "live", startingBid: 5_000 });
    expect(await blockers(seller.id)).toContain("active_listing");

    const bidder = await readyBidder(a.id);
    expect((await bid(bidder, a.id, 5_000)).error).toBeNull();
    expect(await blockers(bidder.id)).toContain("active_bid");

    const sold = await soldAuction(8_000, "ok");
    expect(await blockers(sold.winner.id)).toContain("payment_pending");
    await service().from("buyer_payments").update({ status: "paid", paid_at: iso(-DAY) }).eq("id", sold.paymentId);
    expect(await blockers(sold.winner.id)).toContain("open_transaction");
    expect(await blockers(sold.seller.id)).toContain("open_transaction");
    // Sale completed ends it; so does 60 days after the buyer fee was paid.
    await service().from("buyer_payments").update({ sale_completed_at: iso(-1000) }).eq("id", sold.paymentId);
    expect(await blockers(sold.winner.id)).not.toContain("open_transaction");
    await service().from("buyer_payments").update({ sale_completed_at: null, paid_at: iso(-61 * DAY) }).eq("id", sold.paymentId);
    expect(await blockers(sold.winner.id)).not.toContain("open_transaction");

    const fee = await createUser({ role: "seller" });
    const fa = await createAuction({ seller: fee, status: "withdrawn" });
    await service().from("cancellation_cases").insert({ seller_id: fee.id, auction_id: fa.id, reason: "other", fee_eur: 350, status: "invoiced" });
    expect(await blockers(fee.id)).toContain("cancellation_fee");

    const blocked = await createUser();
    await service().from("profiles").update({ messaging_blocked_at: new Date().toISOString(), messaging_block_reason: "Test" }).eq("id", blocked.id);
    expect(await blockers(blocked.id)).toContain("blocked");

    const admin = await createUser({ role: "admin" });
    expect(await blockers(admin.id)).toContain("admin");
  });

  test("the profile page lists the reasons and the privacy contact, with no close button", async ({ page, context }) => {
    const seller = await createUser({ role: "seller" });
    await createAuction({ seller, status: "live", startingBid: 5_000 });
    await signIn(context, seller);
    await page.goto("/account/setup");
    const section = page.locator("#close-account");
    await expect(section.getByText("You can't close your account yet:")).toBeVisible();
    await expect(section.getByText(/live, scheduled, or still in its sale window/)).toBeVisible();
    await expect(section.getByText("For other requests about your data, contact privacy@biddr.org.")).toBeVisible();
    await expect(section.getByRole("button", { name: "Close your account" })).toHaveCount(0);
  });
});

test.describe("closing an account", () => {
  test.skip(({ isMobile }) => isMobile, "same flow on phones; one run is enough");

  test("removes the personal data, keeps the records anonymously, stops sign-in and frees the email", async ({ page, context, request }) => {
    const user = await createUser({ role: "seller", fullName: "Clara Closer", phone: "+37255500000" });
    await service().from("profiles").update({ stripe_customer_id: `cus_e2e${user.id.replace(/-/g, "")}` }).eq("id", user.id);
    const draft = await createAuction({ seller: user, status: "draft" });
    const rejected = await createAuction({ seller: user, status: "rejected" });
    await setPrivate(rejected.id, { rejection_reason: "Photos are missing.", rejection_category: "standard", rejected_at: iso(-DAY) });
    const fraud = await createAuction({ seller: user, status: "rejected" });
    await setPrivate(fraud.id, { rejection_reason: "The VIN doesn't match.", rejection_category: "fraud_suspected", rejected_at: iso(-DAY) });
    const ended = await createAuction({ seller: user, status: "reserve_not_met" });
    const other = await createAuction({ seller: await createUser({ role: "seller" }), status: "live", startingBid: 5_000 });
    await service().from("watchlist").insert({ user_id: user.id, auction_id: other.id });
    await service().from("notifications").insert({ user_id: user.id, type: "auction_ended", auction_id: ended.id, data: {} });
    const { count: acceptedBefore } = await service().from("legal_acceptances").select("id", { count: "exact", head: true }).eq("user_id", user.id);

    await signIn(context, user);
    await page.goto("/account/setup");
    await page.locator("#close-account").getByRole("button", { name: "Close your account" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel(/Type your username/).fill("someone_else");
    await dialog.getByRole("button", { name: "Close my account" }).click();
    await expect(dialog.getByRole("alert")).toContainText("That isn't your username");
    await dialog.getByLabel(/Type your username/).fill(user.username!);
    await dialog.getByRole("button", { name: "Close my account" }).click();
    await expect(page).toHaveURL(/\/account-closed$/);
    await expect(page.getByRole("heading", { name: "Your account is closed" })).toBeVisible();

    // Personal data is gone.
    const { data: p } = await service().from("profiles").select("full_name, username, phone, stripe_customer_id, country, closed_at").eq("id", user.id).single();
    expect(p).toMatchObject({ full_name: null, phone: null, stripe_customer_id: null, country: null });
    expect(p!.username).toMatch(/^deleted_[0-9a-f]{8}$/);
    expect(p!.closed_at).not.toBeNull();
    const { count: watch } = await service().from("watchlist").select("user_id", { count: "exact", head: true }).eq("user_id", user.id);
    const { count: notes } = await service().from("notifications").select("id", { count: "exact", head: true }).eq("user_id", user.id);
    expect([watch, notes]).toEqual([0, 0]);

    // Drafts and standard rejections are deleted; a fraud rejection and an ended listing stay.
    const ids = async (list: string[]) => ((await service().from("auctions").select("id").in("id", list)).data ?? []).map((r) => r.id as string);
    expect((await ids([draft.id, rejected.id, fraud.id, ended.id])).sort()).toEqual([fraud.id, ended.id].sort());
    const { count: acceptedAfter } = await service().from("legal_acceptances").select("id", { count: "exact", head: true }).eq("user_id", user.id);
    expect(acceptedAfter).toBe(acceptedBefore);
    const { count: closures } = await service().from("account_closures").select("id", { count: "exact", head: true }).eq("user_id", user.id);
    expect(closures).toBe(1);

    // The old address got a confirmation.
    const mail = await latestEmail(user.email);
    expect(mail.text).toContain("Your account has been closed");

    // Sign-in is over, and the address can be used for a new account.
    await expect(userDb(user.email)).rejects.toBeTruthy();
    const anon = anonDb();
    expect((await anon.auth.signInWithPassword({ email: user.email, password: PASSWORD })).error).not.toBeNull();
    const again = await service().auth.admin.createUser({ email: user.email, password: PASSWORD, email_confirm: true });
    expect(again.error).toBeNull();
    await page.goto("/account/setup");
    await expect(page).toHaveURL(/\/login/);

    // Twelve months after the rejection a job removes the retained listing.
    await setPrivate(fraud.id, { rejected_at: iso(-370 * DAY) });
    expect((await request.get(`${APP_URL}/api/account-closure/purge`)).status()).toBe(401);
    const res = await request.get(`${APP_URL}/api/account-closure/purge`, { headers: { authorization: `Bearer ${CRON_SECRET}` } });
    expect(res.status()).toBe(200);
    expect(await ids([fraud.id])).toEqual([]);
  });

  test("an administrator can't close the account from the page", async ({ page, context, seed }) => {
    await signIn(context, seed.admin);
    await page.goto("/account/setup");
    await expect(page.locator("#close-account").getByText(CLOSE_ADMIN)).toBeVisible();
    await expect(page.locator("#close-account").getByRole("button", { name: "Close your account" })).toHaveCount(0);
  });

  test("only the service role can call the closing functions", async () => {
    const user = await createUser();
    const db = await userDb(user.email);
    expect((await db.rpc("account_closure_blockers", { p_user: user.id })).error).not.toBeNull();
    expect((await db.rpc("close_account", { p_user: user.id })).error).not.toBeNull();
    expect((await anonDb().rpc("close_account", { p_user: user.id })).error).not.toBeNull();
    const refused = await service().rpc("close_account", { p_user: (await createUser({ role: "admin" })).id });
    expect(refused.error?.message).toContain("account_closure_blocked");
  });
});

const CLOSE_ADMIN = "Administrator accounts are closed by Biddr, not from this page.";
