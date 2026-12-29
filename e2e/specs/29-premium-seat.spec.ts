// Area 29: buying a premium seat (DECISIONS.md points 9 and 11). The seller pays once
// (Stripe, simulated: lib/stripe-sim.ts; the Payment Element can't run in the tests, so the
// test "pays in the browser" like spec 17), the car is featured with the "Featured" label
// until the auction ends, with an invoice and a receipt. At most N paid seats at once (admin
// setting), with "notify me". Refunds: automatic when withdrawn before going live or when an
// admin removes the seat; after going live only by hand.
import type { BrowserContext, Page } from "@playwright/test";
import { test, expect, signIn, expectAccessible } from "../support/fixtures";
import { createAuction, createUser, getAuction, iso, notificationsFor, service, setAuction, DAY, HOUR, type TestUser } from "../support/factory";
import { SEAT_MESSAGES, seatPaymentError } from "../../lib/premium-seat-messages";
import { markPaidInBrowser } from "../support/premium";
import { sendWebhook } from "../support/stripe";
import { existsSync, readFileSync } from "node:fs";

test.describe.configure({ mode: "serial" });
test.skip(({ isMobile }) => isMobile, "payments and settings: runs once (the dialog is checked on desktop)");

async function setSettings(price: number, limit: number) {
  await service().from("site_settings").upsert([
    { key: "premium_seat_price_eur", value: price },
    { key: "premium_seat_limit", value: limit },
  ]);
}

async function activePaid(): Promise<number> {
  const { count } = await service()
    .from("auctions")
    .select("id", { count: "exact", head: true })
    .eq("premium_seat_source", "paid")
    .gt("premium_seat_until", new Date().toISOString())
    .in("status", ["upcoming", "live"]);
  return count ?? 0;
}

/** Starts the payment as the signed-in seller, "pays in the browser", confirms. Returns the PaymentIntent. */
async function buySeat(page: Page, auctionId: string): Promise<string> {
  const intent = await page.request.post("/api/premium-seat/intent", { data: { auctionId } });
  expect(intent.status()).toBe(200);
  const { clientSecret, amountEur } = (await intent.json()) as { clientSecret: string; amountEur: number };
  expect(amountEur).toBe(29);
  const pi = clientSecret.replace(/_secret_.*$/, "");
  // Not paid yet: the confirm route refuses.
  expect((await page.request.post("/api/premium-seat/confirm", { data: { paymentIntentId: pi } })).status()).toBe(409);
  markPaidInBrowser(pi);
  const done = await page.request.post("/api/premium-seat/confirm", { data: { paymentIntentId: pi } });
  expect(done.status()).toBe(200);
  expect(await done.json()).toEqual({ status: "paid" });
  return pi;
}

/** Starts a payment as the signed-in seller; returns the PaymentIntent (not paid yet). */
async function startIntent(page: Page, auctionId: string): Promise<string> {
  const intent = await page.request.post("/api/premium-seat/intent", { data: { auctionId } });
  expect(intent.status()).toBe(200);
  return ((await intent.json()) as { clientSecret: string }).clientSecret.replace(/_secret_.*$/, "");
}

/** How many refunds the Stripe simulator made for this payment. */
function refundsMade(pi: string): number {
  const file = "e2e/.state/stripe-sim-seat-refunds.json";
  return existsSync(file) ? ((JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown[]>)[pi]?.length ?? 0) : 0;
}

function webhookObject(pi: string, auctionId: string, sellerId: string, purchaseId: string | null) {
  return { id: pi, object: "payment_intent", status: "succeeded", amount: 2900, currency: "eur", metadata: { kind: "premium_seat", auction_id: auctionId, user_id: sellerId, ...(purchaseId ? { purchase_id: purchaseId } : {}) } };
}

async function purchaseOf(auctionId: string) {
  const { data } = await service().from("premium_seat_purchases").select("*").eq("auction_id", auctionId).order("created_at", { ascending: false }).limit(1).single();
  return data as Record<string, unknown> & { id: string; status: string };
}

async function documentsOf(purchaseId: string) {
  const [{ data: invoices }, { data: receipts }] = await Promise.all([
    service().from("invoices").select("kind, total_cents, details, buyer_id").eq("buyer_payment_id", purchaseId),
    service().from("receipts").select("type, amount, details, buyer_id").eq("buyer_payment_id", purchaseId),
  ]);
  return { invoices: invoices ?? [], receipts: receipts ?? [] };
}

async function asAdmin(context: BrowserContext, admin: TestUser) {
  await signIn(context, admin);
}

test.describe("premium seat", () => {
  test.beforeAll(async () => setSettings(29, 50));
  test.afterAll(async () => setSettings(29, 5));

  test("buy: price, what it gives and the refund rules before paying; then featured (labelled), with invoice, receipt and a notification", async ({ page, context }) => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, startsAt: iso(-DAY), endsAt: iso(2 * DAY) });
    await signIn(context, seller);
    await page.goto("/account/listings");
    const row = page.locator("li", { has: page.locator(`a[href="/auctions/${a.id}"]`) }).first();
    await row.getByRole("button", { name: `Feature this car: ${a.title}` }).click();
    const dialog = page.getByRole("dialog", { name: "Feature this car" });
    await expect(dialog).toContainText("€29, VAT included");
    await expect(dialog).toContainText('labelled "Featured", until the auction ends');
    await expect(dialog).toContainText("If you withdraw the auction before it goes live, or Biddr removes the seat, you get your money back automatically.");
    await expect(dialog).toContainText("Once the auction has gone live there's no automatic refund.");
    await expect(dialog).toContainText("Optional");
    await expect(dialog.getByRole("button", { name: "Continue to payment" })).toBeVisible();
    await expectAccessible(page, "Feature this car");
    await page.keyboard.press("Escape");

    const pi = await buySeat(page, a.id);
    const purchase = await purchaseOf(a.id);
    expect(purchase).toMatchObject({ status: "paid", amount_cents: 2900, payment_intent_id: pi });
    const auction = await getAuction<{ premium_seat_source: string; premium_seat_until: string; ends_at: string }>(a.id);
    expect(auction.premium_seat_source).toBe("paid");
    expect(Date.parse(auction.premium_seat_until)).toBe(Date.parse(auction.ends_at));
    // Invoice and receipt like the buyer's premium, for the seller.
    const docs = await documentsOf(purchase.id);
    expect(docs.invoices).toEqual([expect.objectContaining({ kind: "invoice", total_cents: 2900, buyer_id: seller.id, details: expect.objectContaining({ product: "premium_seat" }) })]);
    expect(docs.receipts).toEqual([expect.objectContaining({ type: "payment", amount: 2900, buyer_id: seller.id })]);
    await expect.poll(async () => (await notificationsFor(seller, "premium_seat_paid")).length).toBe(1);
    // Confirming again changes nothing.
    expect(await (await page.request.post("/api/premium-seat/confirm", { data: { paymentIntentId: pi } })).json()).toEqual({ status: "paid" });

    await page.reload();
    await expect(row.locator('[data-feature-state="featured"]')).toContainText("Featured on the home page until");
    await expect(row.getByRole("link", { name: /^Invoice BID-\d{4}-\d{5} \(PDF\)$/ })).toBeVisible();
    await expect(row.getByRole("link", { name: /^Receipt R-\d{4}-\d{4} \(PDF\)$/ })).toBeVisible();
    // The seller can open their own invoice.
    const href = await row.getByRole("link", { name: /^Invoice / }).getAttribute("href");
    const pdf = await page.request.get(href!);
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()["content-type"]).toBe("application/pdf");

    // On the home page: in the carousel (it ends in 2 days, so only thanks to the seat), labelled.
    await page.goto("/");
    const slide = page.getByRole("region", { name: "Featured cars" }).locator(`[data-slide="${a.id}"]`);
    await expect(slide).toHaveCount(1);
    await expect(slide.locator("[data-featured-label]")).toHaveText("Featured");
  });

  test("the limit: when every place is taken, buying is refused and the seller can be notified; raising the limit (admin, logged) notifies them", async ({ page, context, seed }) => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, startsAt: iso(-DAY), endsAt: iso(2 * DAY) });
    await setSettings(29, Math.max(1, await activePaid()));
    await signIn(context, seller);
    await page.goto("/account/listings");
    const row = page.locator("li", { has: page.locator(`a[href="/auctions/${a.id}"]`) }).first();
    await expect(row.locator('[data-feature-state="full"]')).toContainText("All featured places are taken right now.");
    const refused = await page.request.post("/api/premium-seat/intent", { data: { auctionId: a.id } });
    expect(refused.status()).toBe(409);
    expect(await refused.json()).toMatchObject({ error: SEAT_MESSAGES.full, full: true });
    await row.getByRole("button", { name: `Notify me when a place frees up: ${a.title}` }).click();
    await expect(row.getByText("We'll notify you when a place frees up.")).toBeVisible();
    const { data: waiting } = await service().from("premium_seat_waitlist").select("seller_id, notified_at").eq("auction_id", a.id).single();
    expect(waiting).toEqual({ seller_id: seller.id, notified_at: null });

    // An admin raises the limit (Admin → Premium seats, logged): the waiting seller is told.
    await asAdmin(context, seed.admin);
    await page.goto("/admin/premium-seats");
    await expect(page.getByRole("heading", { level: 1, name: "Premium seats" })).toBeVisible();
    await page.getByLabel("Paid seats at the same time").fill(String((await activePaid()) + 5));
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByText(/^Saved\./)).toBeVisible();
    await expect.poll(async () => (await notificationsFor(seller, "premium_seat_available")).length).toBe(1);
    const { data: log } = await service().from("admin_actions").select("action").eq("action", "premium_seat.settings").order("created_at", { ascending: false }).limit(1);
    expect(log).toHaveLength(1);
    await expectAccessible(page, "Admin: premium seats");
  });

  test("refunds: withdrawn before going live → automatic; an admin removes a seat → automatic; live → only an admin's manual refund", async ({ page, context, seed }) => {
    await setSettings(29, 50);
    const seller = await createUser({ role: "seller" });
    const scheduled = await createAuction({ seller, status: "upcoming", startsAt: iso(DAY), endsAt: iso(3 * DAY) });
    const removed = await createAuction({ seller, startsAt: iso(-DAY), endsAt: iso(2 * DAY) });
    const live = await createAuction({ seller, startsAt: iso(-DAY), endsAt: iso(2 * DAY) });
    await signIn(context, seller);
    for (const a of [scheduled, removed, live]) await buySeat(page, a.id);

    // The seller withdraws the scheduled auction: refunded automatically.
    await page.goto("/account/listings");
    await page.getByRole("button", { name: `Withdraw listing: ${scheduled.title}` }).click();
    await page.getByRole("dialog", { name: "Withdraw this listing?" }).getByRole("button", { name: "Withdraw listing" }).click();
    await expect.poll(async () => (await purchaseOf(scheduled.id)).status).toBe("refunded");
    expect(await getAuction<{ premium_seat_until: string | null }>(scheduled.id)).toMatchObject({ premium_seat_until: null });
    const purchaseId = (await purchaseOf(scheduled.id)).id;
    await expect.poll(async () => (await documentsOf(purchaseId)).receipts.map((r) => r.type).sort()).toEqual(["payment", "refund"]);
    expect((await documentsOf(purchaseId)).invoices.map((i) => i.kind).sort()).toEqual(["credit_note", "invoice"]);
    await expect.poll(async () => (await notificationsFor(seller, "premium_seat_refunded")).length).toBe(1);

    // A live auction withdrawn by an admin: no automatic refund.
    await asAdmin(context, seed.admin);
    await page.goto(`/admin/auctions/${live.id}`);
    await page.getByRole("button", { name: "Withdraw auction", exact: true }).click();
    const withdrawDialog = page.getByRole("dialog").or(page.getByRole("alertdialog")).last();
    await withdrawDialog.getByLabel("Reason", { exact: true }).selectOption("seller_request");
    await withdrawDialog.getByRole("button", { name: /^Withdraw/ }).click();
    await expect.poll(async () => (await getAuction<{ status: string }>(live.id)).status).toBe("withdrawn");
    expect((await purchaseOf(live.id)).status).toBe("paid");

    // Admin → Premium seats: Remove refunds a paid seat automatically; Refund refunds by hand. Both logged.
    await page.goto("/admin/premium-seats");
    const removeRow = page.locator(`[data-seat-purchase="${(await purchaseOf(removed.id)).id}"]`);
    await removeRow.getByLabel("Reason (kept in the admin log)").fill("Photos don't match the car");
    await removeRow.getByRole("button", { name: `Remove seat for ${removed.title}` }).click();
    // The list refreshes: the row now says it was refunded, with the reason.
    await expect(removeRow).toContainText("Refunded");
    await expect(removeRow).toContainText("(Photos don't match the car)");
    expect((await purchaseOf(removed.id)).status).toBe("refunded");
    expect(await getAuction<{ premium_seat_until: string | null }>(removed.id)).toMatchObject({ premium_seat_until: null });

    const liveRow = page.locator(`[data-seat-purchase="${(await purchaseOf(live.id)).id}"]`);
    await liveRow.getByLabel("Reason (kept in the admin log)").fill("Goodwill after the withdrawal");
    await liveRow.getByRole("button", { name: `Refund the premium seat for ${live.title}` }).click();
    await expect(liveRow).toContainText("(Goodwill after the withdrawal)");
    expect((await purchaseOf(live.id)).status).toBe("refunded");
    const { data: log } = await service().from("admin_actions").select("action").in("auction_id", [removed.id, live.id]);
    expect(log!.map((l) => l.action)).toEqual(expect.arrayContaining(["premium_seat.remove", "premium_seat.refund"]));
  });

  test("the sell confirmation page offers it as optional, after scheduling; a draft can't buy one", async ({ page, context }) => {
    const seller = await createUser({ role: "seller" });
    const draft = await createAuction({ seller, status: "draft" });
    await signIn(context, seller);
    await page.goto(`/sell/submitted?id=${draft.id}`);
    const offer = page.locator("[data-feature-offer]");
    await expect(offer).toContainText("Optional: feature this car");
    await expect(offer).toContainText("€29 (VAT included)");
    await expect(offer).toContainText('labelled "Featured"');
    const refused = await page.request.post("/api/premium-seat/intent", { data: { auctionId: draft.id } });
    expect(refused.status()).toBe(409);
    expect(await refused.json()).toMatchObject({ error: SEAT_MESSAGES.notAvailable });
    const upcoming = await createAuction({ seller, status: "upcoming", startsAt: iso(HOUR), endsAt: iso(DAY) });
    await page.goto("/account/listings");
    await expect(page.getByRole("button", { name: `Feature this car: ${upcoming.title}` })).toBeVisible();
    await expect(page.getByRole("button", { name: `Feature this car: ${draft.title}` })).toHaveCount(0);
  });

  test("the messages, one per reason and shown before the card is charged: already featured (with the date), not scheduled or live, all places taken, ends too soon", async ({ page, context }) => {
    await setSettings(29, 50);
    const seller = await createUser({ role: "seller" });
    await signIn(context, seller);
    const intent = async (auctionId: string) => {
      const res = await page.request.post("/api/premium-seat/intent", { data: { auctionId } });
      return { status: res.status(), body: (await res.json()) as { error?: string; full?: boolean; clientSecret?: string } };
    };

    // Already featured: the message names the date the seat lasts until.
    const featured = await createAuction({ seller, startsAt: iso(-DAY), endsAt: iso(2 * DAY) });
    await buySeat(page, featured.id);
    const until = (await getAuction<{ premium_seat_until: string }>(featured.id)).premium_seat_until;
    const again = await intent(featured.id);
    expect(again.status).toBe(409);
    expect(again.body.error).toBe(SEAT_MESSAGES.featured(until));
    expect(again.body.error).toMatch(/^This car is already featured until \d{1,2} \w+ \d{4}\.$/);

    // Not scheduled or live: a draft, and an auction whose end time has passed.
    const draft = await createAuction({ seller, status: "draft" });
    expect((await intent(draft.id)).body.error).toBe("Only a scheduled or live auction can be featured.");
    const over = await createAuction({ seller, startsAt: iso(-DAY), endsAt: iso(-HOUR) });
    expect((await intent(over.id)).body.error).toBe("Only a scheduled or live auction can be featured.");

    // Less than an hour left: too soon, with no waitlist offered; with an hour and a bit left it can be bought.
    const soon = await createAuction({ seller, startsAt: iso(-DAY), endsAt: iso(30 * 60_000) });
    const tooSoon = await intent(soon.id);
    expect(tooSoon.status).toBe(409);
    expect(tooSoon.body).toEqual({ error: "This auction ends too soon to be featured.", full: false });
    await page.goto("/account/listings");
    const row = page.locator("li", { has: page.locator(`a[href="/auctions/${soon.id}"]`) }).first();
    await expect(row.locator('[data-feature-state="too_soon"]')).toContainText("This auction ends too soon to be featured.");
    await expect(row.getByRole("button", { name: /Feature this car/ })).toHaveCount(0);
    const enough = await createAuction({ seller, startsAt: iso(-DAY), endsAt: iso(HOUR + 5 * 60_000) });
    expect((await intent(enough.id)).status).toBe(200);

    // All places taken: the waitlist message (an auction that ends too soon still gets "too soon", not the waitlist).
    const waiting = await createAuction({ seller, startsAt: iso(-DAY), endsAt: iso(2 * DAY) });
    await setSettings(29, Math.max(1, await activePaid()));
    expect(await intent(waiting.id)).toEqual({ status: 409, body: { error: "All featured places are taken right now. Join the waitlist and we'll tell you when one frees up.", full: true } });
    expect((await intent(soon.id)).body.error).toBe("This auction ends too soon to be featured.");
    await setSettings(29, 50);
  });

  test("a payment that can't give the seat is refunded and says how much; a card error says declined, other errors don't", async ({ page, context }) => {
    await setSettings(29, 50);
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, startsAt: iso(-DAY), endsAt: iso(2 * DAY) });
    await signIn(context, seller);
    const intent = await page.request.post("/api/premium-seat/intent", { data: { auctionId: a.id } });
    const { clientSecret } = (await intent.json()) as { clientSecret: string };
    const pi = clientSecret.replace(/_secret_.*$/, "");
    // The auction ends while the seller is paying: the payment goes through, the seat can't be given.
    await setAuction(a.id, { ends_at: iso(-1000) });
    markPaidInBrowser(pi);
    const done = await page.request.post("/api/premium-seat/confirm", { data: { paymentIntentId: pi } });
    expect(done.status()).toBe(200);
    expect(await done.json()).toEqual({ status: "refunded", amountEur: 29 });
    expect((await purchaseOf(a.id)).status).toBe("refunded");
    // Confirming again (the webhook got there first, or a reload) gives the same answer instead of an error.
    const twice = await page.request.post("/api/premium-seat/confirm", { data: { paymentIntentId: pi } });
    expect(await twice.json()).toEqual({ status: "refunded", amountEur: 29 });

    expect(SEAT_MESSAGES.refunded(29)).toBe("We couldn't feature this car, so we've refunded €29 to your card.");
    expect(SEAT_MESSAGES.refunded(29.5)).toBe("We couldn't feature this car, so we've refunded €29.50 to your card.");
    // Stripe's real card errors say declined; a typo in the card number keeps Stripe's own words; the rest is a connection problem.
    expect(seatPaymentError({ type: "card_error", message: "Your card has insufficient funds." })).toBe("Your card was declined. Try another card.");
    expect(seatPaymentError({ type: "validation_error", message: "Your card number is incomplete." })).toBe("Your card number is incomplete.");
    expect(seatPaymentError({ type: "api_connection_error", message: "Network error" })).not.toMatch(/declined/);
    expect(seatPaymentError({ type: "invalid_request_error" })).not.toMatch(/declined/);
  });
  test("the purchase row is gone when the payment succeeds: refunded on its own, once, the seller is told how much, the admins are told", async ({ page, context, request }) => {
    await setSettings(29, 50);
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, startsAt: iso(-DAY), endsAt: iso(2 * DAY) });
    await signIn(context, seller);
    const pi = await startIntent(page, a.id);
    const { data: row } = await service().from("premium_seat_purchases").select("id").eq("payment_intent_id", pi).single();
    // Someone deletes the row while the payment form is open.
    await service().from("premium_seat_purchases").delete().eq("id", row!.id);
    markPaidInBrowser(pi);
    // The browser's confirm and two webhooks arrive at the same time.
    const [one, two, hook1, hook2] = await Promise.all([
      page.request.post("/api/premium-seat/confirm", { data: { paymentIntentId: pi } }),
      page.request.post("/api/premium-seat/confirm", { data: { paymentIntentId: pi } }),
      sendWebhook(request, "payment_intent.succeeded", webhookObject(pi, a.id, seller.id, row!.id)),
      sendWebhook(request, "payment_intent.succeeded", webhookObject(pi, a.id, seller.id, row!.id)),
    ]);
    for (const r of [one, two]) {
      expect(r.status()).toBe(200);
      expect(await r.json()).toEqual({ status: "refunded", amountEur: 29 });
    }
    expect([hook1.res.status(), hook2.res.status()]).toEqual([200, 200]);
    // Exactly one refund, no seat, a log entry and a notification for the admins.
    expect(refundsMade(pi)).toBe(1);
    const again = await sendWebhook(request, "payment_intent.succeeded", webhookObject(pi, a.id, seller.id, row!.id));
    expect(again.res.status()).toBe(200);
    expect(refundsMade(pi)).toBe(1);
    expect((await getAuction(a.id)).premium_seat_until).toBeNull();
    const { data: logs } = await service().from("admin_actions").select("action, details").eq("action", "premium_seat.auto_refund");
    expect((logs ?? []).filter((l) => (l.details as { payment_intent?: string }).payment_intent === pi).length).toBeGreaterThanOrEqual(1);
    const { data: alerts } = await service().from("notifications").select("data").eq("type", "premium_seat_problem");
    expect((alerts ?? []).some((n) => (n.data as { payment_intent?: string }).payment_intent === pi)).toBe(true);
  });

  test("the webhook alone is enough: no browser, no purchase row → refunded", async ({ page, context, request }) => {
    await setSettings(29, 50);
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, startsAt: iso(-DAY), endsAt: iso(2 * DAY) });
    await signIn(context, seller);
    const pi = await startIntent(page, a.id);
    await service().from("premium_seat_purchases").delete().eq("payment_intent_id", pi);
    markPaidInBrowser(pi);
    const hook = await sendWebhook(request, "payment_intent.succeeded", webhookObject(pi, a.id, seller.id, null));
    expect(hook.res.status()).toBe(200);
    expect(refundsMade(pi)).toBe(1);
  });

  test("the seat is taken between starting and paying: refunded once, with a credit note and a refund receipt", async ({ page, context, request }) => {
    await setSettings(29, 50);
    const seller = await createUser({ role: "seller" });
    const other = await createUser({ role: "seller" });
    const a = await createAuction({ seller, startsAt: iso(-DAY), endsAt: iso(2 * DAY) });
    const b = await createAuction({ seller: other, startsAt: iso(-DAY), endsAt: iso(2 * DAY) });
    await signIn(context, seller);
    const pi = await startIntent(page, a.id);
    // Meanwhile somebody else buys the last place (earlier tests' seats count too, so the limit is set from the count).
    await setSettings(29, (await activePaid()) + 1);
    await signIn(context, other);
    await buySeat(page, b.id);
    await signIn(context, seller);
    markPaidInBrowser(pi);
    const done = await page.request.post("/api/premium-seat/confirm", { data: { paymentIntentId: pi } });
    expect(await done.json()).toEqual({ status: "refunded", amountEur: 29 });
    const hook = await sendWebhook(request, "payment_intent.succeeded", webhookObject(pi, a.id, seller.id, null));
    expect(hook.res.status()).toBe(200);
    expect(refundsMade(pi)).toBe(1);
    const p = await purchaseOf(a.id);
    expect(p.status).toBe("refunded");
    const docs = await documentsOf(p.id);
    expect(docs.invoices.map((i) => i.kind).sort()).toEqual(["credit_note", "invoice"]);
    expect(docs.receipts.map((r) => r.type).sort()).toEqual(["payment", "refund"]);
    expect((await getAuction(a.id)).premium_seat_until).toBeNull();
    await setSettings(29, 50);
  });

  test("a new seat can be bought after the earlier one expired (one ACTIVE paid seat per auction)", async ({ page, context }) => {
    await setSettings(29, 50);
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, startsAt: iso(-DAY), endsAt: iso(2 * DAY) });
    await signIn(context, seller);
    await buySeat(page, a.id);
    // The seat lapses (the seller relisted the car, or it simply ended).
    await setAuction(a.id, { premium_seat_until: iso(-HOUR) });
    const second = await buySeat(page, a.id);
    const { data: purchases } = await service().from("premium_seat_purchases").select("status, expired_at, payment_intent_id").eq("auction_id", a.id);
    expect(purchases?.filter((p) => p.status === "paid")).toHaveLength(2);
    expect(purchases?.filter((p) => p.status === "paid" && p.expired_at === null).map((p) => p.payment_intent_id)).toEqual([second]);
    expect((await getAuction(a.id)).premium_seat_until).not.toBeNull();
    expect(refundsMade(second)).toBe(0);
  });
});
