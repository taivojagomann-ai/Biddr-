// Area 34: business sellers (DECISIONS.md point 20). A business profile kept once (VIES checked with
// a mock service), Biddr's check of it before business listings can be scheduled, the VAT choice
// shown on the listing, buyers who are always private persons, and reverse charge on the premium
// seat invoice for a VIES-valid VAT number in another EU country.
import type { Page } from "@playwright/test";
import { test, expect, signIn, expectAccessible } from "../support/fixtures";
import { createAuction, createBusinessProfile, createUser, getAuction, iso, notificationsFor, service, DAY, type TestUser } from "../support/factory";
import { continueButton } from "../support/sell";
import { markPaidInBrowser } from "../support/premium";

test.describe.configure({ mode: "serial" });

async function profileOf(userId: string) {
  const { data } = await service().from("business_profiles").select("*").eq("user_id", userId).maybeSingle();
  return data as Record<string, unknown> | null;
}

async function fillProfile(page: Page, o: { vat?: string; consumer?: boolean } = {}) {
  await page.goto("/account/setup");
  await page.getByText("Set up a business profile").click();
  await page.getByLabel("Company name").fill("Demo Motors OÜ");
  await page.getByLabel("Registry code").fill("12345678");
  await page.getByLabel("Country of registration").selectOption("EE");
  await page.getByLabel("Business address").fill("Mere pst 1, 10111 Tallinn");
  await page.getByLabel("Business email").fill("sales@demo-motors.example");
  await page.getByLabel("Business phone").fill("+372 5123 4567");
  if (o.vat) await page.getByLabel("VAT number (optional)").fill(o.vat);
  await page.getByLabel("I confirm that the business only offers products and services that comply with EU law.").check();
  if (o.consumer !== false) await page.getByLabel("I understand").check();
}

test.describe("business profile", () => {
  test.skip(({ isMobile }) => isMobile, "covered on desktop");

  test("set up once: required fields, the EU-law box and the consumer notice; saved as Not checked; admins are told; the notice is kept", async ({ page, context, seed }) => {
    const seller = await createUser({ role: "seller" });
    await signIn(context, seller);
    await page.goto("/account/setup");
    await page.getByText("Set up a business profile").click();
    await expectAccessible(page, "Profile: business section");

    // Nothing filled in: every required field and both boxes are named.
    await page.getByRole("button", { name: "Save and submit for a check" }).click();
    await expect(page.getByText("Enter the company name.")).toBeVisible();
    await expect(page.getByText("Enter the registry code.")).toBeVisible();
    await expect(page.getByText("Confirm that the business complies with EU law.")).toBeVisible();
    await expect(page.getByText("Confirm that you understand.")).toBeVisible();
    await expect(page.getByText("consumer law applies to you as the seller")).toBeVisible();
    expect(await profileOf(seller.id)).toBeNull();

    await fillProfile(page);
    await page.getByRole("button", { name: "Save and submit for a check" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Business profile saved." })).toBeVisible();
    const row = await profileOf(seller.id);
    expect(row).toMatchObject({ company_name: "Demo Motors OÜ", registry_code: "12345678", country: "EE", status: "not_checked", vat_number: null, vat_status: null });
    expect(row!.consumer_notice_confirmed_at).toBeTruthy();
    expect(row!.eu_law_confirmed_at).toBeTruthy();
    await expect.poll(async () => (await notificationsFor(seed.admin, "business_submitted")).length).toBeGreaterThan(0);

    // The status shows in the profile and the notice stays (no box the second time).
    await page.reload();
    await expect(page.locator("[data-business-status]")).toHaveAttribute("data-business-status", "not_checked");
    await expect(page.getByText("Waiting for Biddr's check").first()).toBeVisible();
    // Same layout as Identity: icon + coloured status text, a plain sentence, no box.
    const line = page.locator("#business [data-business-status]");
    await expect(line.locator('[data-status-icon="waiting"]')).toBeVisible();
    await expect(line).toHaveClass(/text-status-neutral/);
    await expect(page.locator("#business")).toContainText("We usually check business details within one working day.");
    await expect(page.getByText("You confirmed this on")).toBeVisible();
    await expect(page.getByLabel("I understand")).toHaveCount(0);
  });

  test("VIES (mock): a valid VAT number stores the name and date; an invalid one shows the VIES error; VIES down keeps the number to check later", async ({ page, context }) => {
    const seller = await createUser({ role: "seller" });
    await signIn(context, seller);

    await fillProfile(page, { vat: "DE 123 456 781" });
    await page.getByRole("button", { name: "Save and submit for a check" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Business profile saved." })).toBeVisible();
    expect(await profileOf(seller.id)).toMatchObject({ vat_number: "DE123456781", vat_status: "valid", vat_name: "Mock Company DE OÜ" });
    expect((await profileOf(seller.id))!.vat_checked_at).toBeTruthy();
    await page.reload();
    await expect(page.locator('[data-vat-status="valid"]')).toContainText("VAT number valid in VIES (registered as Mock Company DE OÜ)");

    await page.getByLabel("VAT number (optional)").fill("DE123456780");
    await page.getByRole("button", { name: "Save business profile" }).click();
    await expect(page.getByText("The EU VAT number check (VIES) did not find this number.")).toBeVisible();
    expect(await profileOf(seller.id)).toMatchObject({ vat_number: "DE123456780", vat_status: "invalid", vat_name: null });

    await page.getByLabel("VAT number (optional)").fill("DE123456789");
    await page.getByRole("button", { name: "Save business profile" }).click();
    await expect(page.getByText("The EU VAT number check (VIES) is not available right now.")).toBeVisible();
    expect(await profileOf(seller.id)).toMatchObject({ vat_number: "DE123456789", vat_status: "unavailable" });
  });

  test("private fields: only the owner reads the profile; a member can't read or write someone else's", async () => {
    const seller = await createUser({ role: "seller" });
    const other = await createUser();
    await createBusinessProfile(seller);
    const { userDb } = await import("../support/supabase");
    const asOther = await userDb(other.email);
    const peek = await asOther.from("business_profiles").select("address, phone").eq("user_id", seller.id);
    expect(peek.data ?? []).toEqual([]);
    const write = await asOther.from("business_profiles").insert({ user_id: other.id, company_name: "X", registry_code: "1", country: "EE", address: "a b c d e", email: "a@b.c", phone: "+3725123456", eu_law_confirmed_at: iso(0), consumer_notice_confirmed_at: iso(0) });
    expect(write.error).not.toBeNull();
    const asSeller = await userDb(seller.email);
    const mine = await asSeller.from("business_profiles").select("address, phone").eq("user_id", seller.id);
    expect(mine.data).toHaveLength(1);
  });
});

test.describe("sell as a business", () => {
  test.skip(({ isMobile }) => isMobile, "covered on desktop");

  test("Business needs a profile first; with one, name and registry code are read-only and the VAT choice is required", async ({ page, context }) => {
    const none = await createUser({ role: "seller" });
    await signIn(context, none);
    await page.goto("/sell");
    await page.getByRole("radio", { name: "Business" }).check();
    await expect(page.getByText("Set up your business profile once, then sell as a business.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Open your profile" })).toHaveAttribute("href", /\/account\/setup/);

    const seller = await createUser({ role: "seller" });
    await createBusinessProfile(seller, { companyName: "Demo Motors OÜ", registryCode: "12345678", status: "not_checked" });
    await context.clearCookies();
    await signIn(context, seller);
    await page.goto("/sell");
    await page.getByRole("radio", { name: "Business" }).check();
    await expect(page.getByLabel("Company name")).toHaveValue("Demo Motors OÜ");
    await expect(page.getByLabel("Company name")).toHaveAttribute("readonly", "");
    await expect(page.getByLabel("Registry code")).toHaveValue("12345678");
    await expect(page.getByText("Business profile: Waiting for Biddr's check.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Edit it in your profile" })).toHaveAttribute("href", "/account/setup#business");
    await expect(page.getByRole("radio", { name: "Price includes VAT" })).not.toBeChecked();
    await expect(page.getByRole("radio", { name: "Margin scheme (VAT not shown separately)" })).not.toBeChecked();
    await expectAccessible(page, "Sell: business seller");
    await continueButton(page).click();
    await expect(page.getByText("Choose how the price treats VAT.")).toBeVisible();
  });
});

test.describe("the check before scheduling", () => {
  test.skip(({ isMobile }) => isMobile, "admin part runs on desktop");

  test("a business listing can't be scheduled until the profile is checked; the admin checks it (logged); the seller is told; the badge shows", async ({ page, context, seed }) => {
    const seller = await createUser({ role: "seller" });
    await createBusinessProfile(seller, { companyName: "Demo Motors OÜ", registryCode: "12345678", status: "not_checked", vatNumber: "DE123456781" });
    const a = await createAuction({
      seller, status: "draft", sellerType: "dealer", dealerName: "Demo Motors OÜ", dealerRegistryCode: "12345678",
      startsAt: iso(DAY), endsAt: iso(3 * DAY), extra: { vat_treatment: "includes_vat" },
    });

    // The seller sees why it waits.
    await signIn(context, seller);
    await page.goto("/account/listings");
    await expect(page.locator("[data-business-waiting]")).toContainText("Biddr is checking your business profile");
    await page.context().clearCookies();

    // The admin can't schedule it yet.
    await signIn(context, seed.admin);
    await page.goto(`/admin/auctions/${a.id}`);
    await page.getByRole("button", { name: "Approve and schedule", exact: true }).click();
    await page.getByRole("dialog").or(page.getByRole("alertdialog")).last().getByRole("button", { name: "Approve and schedule" }).click();
    await expect(page.getByText("check the seller's business profile").first()).toBeVisible();
    expect((await getAuction<{ status: string }>(a.id)).status).toBe("draft");

    // Users → Business profiles: the register link, the Stripe name, the VAT result and the checklist.
    await page.goto("/admin/users");
    const card = page.locator(`#business-${seller.id}`);
    await expect(card).toContainText("Demo Motors OÜ");
    await expect(card.getByRole("link", { name: /Search in the e-Business Register \(Estonia\)/ })).toHaveAttribute("href", /ariregister\.rik\.ee.*12345678/);
    await expect(card).toContainText("Stripe-verified name");
    await expect(card).toContainText("DE123456781: valid in VIES");
    await expectAccessible(page, "Admin: business profiles");

    await expect(card.locator('[data-business-status="not_checked"] [data-status-icon="waiting"]')).toBeVisible();

    // Needs changes (with a reason) first, then checked.
    await card.getByRole("button", { name: "Needs changes: Demo Motors OÜ" }).click();
    await page.getByRole("dialog").getByLabel("Reason (shown to the seller)").fill("Please upload the authorisation.");
    await page.getByRole("dialog").getByRole("button", { name: "Send" }).click();
    await expect.poll(async () => (await profileOf(seller.id))?.status).toBe("needs_changes");
    expect((await profileOf(seller.id))?.status_reason).toBe("Please upload the authorisation.");
    await expect(card.locator('[data-business-status="needs_changes"] [data-status-icon="attention"]')).toBeVisible();
    await expect.poll(async () => (await notificationsFor(seller, "business_needs_changes")).length).toBe(1);

    await page.reload();
    await expect(card.getByRole("button", { name: "Mark as checked" })).toBeDisabled();
    await card.getByLabel("Company exists and is active").check();
    await card.getByLabel("Verified person is a board member or has a valid authorisation").check();
    await card.getByRole("button", { name: "Mark as checked" }).click();
    await expect.poll(async () => (await profileOf(seller.id))?.status).toBe("checked");
    await expect.poll(async () => (await notificationsFor(seller, "business_checked")).length).toBe(1);
    const { data: logged } = await service().from("admin_actions").select("action, details").in("action", ["business.checked", "business.needs_changes"]).contains("details", { user_id: seller.id });
    expect((logged ?? []).map((l) => l.action).sort()).toEqual(["business.checked", "business.needs_changes"]);

    // Now it can be scheduled.
    await page.goto(`/admin/auctions/${a.id}`);
    await page.getByRole("button", { name: "Approve and schedule", exact: true }).click();
    await page.getByRole("dialog").or(page.getByRole("alertdialog")).last().getByRole("button", { name: "Approve and schedule" }).click();
    await expect.poll(async () => (await getAuction<{ status: string }>(a.id)).status).toBe("upcoming");

    // Buyers see "Business: <company>" and the registry code as plain text, with no "Business seller" badge.
    await page.context().clearCookies();
    await page.goto(`/auctions/${a.id}`);
    const card2 = page.getByRole("region", { name: "Seller" });
    await expect(card2).not.toContainText("Business seller");
    await expect(card2).toContainText("Business: Demo Motors OÜ");
    await expect(card2).toContainText("Registry code 12345678");

    // The seller's profile: Checked by Biddr, with the same icon and colour as Identity "Verified".
    await page.context().clearCookies();
    await signIn(context, seller);
    await page.goto("/account/setup");
    const done = page.locator("#business [data-business-status]");
    await expect(done).toHaveAttribute("data-business-status", "checked");
    await expect(done).toContainText("Checked by Biddr");
    await expect(done).toHaveClass(/text-status-success/);
    await expect(done.locator('[data-status-icon="passed"]')).toBeVisible();
    await expect(page.locator("#business")).toContainText(/Demo Motors OÜ was checked on .+\. Buyers see your company name on your listings\./);
    await expect(page.locator("#business .border.border-line.bg-asphalt\\/40")).toHaveCount(0);
  });
});

test.describe("on the auction page", () => {
  test("a business listing shows its VAT choice as a plain line; a private one shows none; the seller card has no Business seller badge", async ({ page }) => {
    const incl = await createUser({ role: "seller" });
    await createBusinessProfile(incl, { status: "checked" });
    const withVat = await createAuction({ seller: incl, sellerType: "dealer", dealerName: "Demo Motors OÜ", dealerRegistryCode: "12345678", extra: { vat_treatment: "includes_vat" } });
    const margin = await createUser({ role: "seller" });
    await createBusinessProfile(margin, { status: "not_checked" });
    const withMargin = await createAuction({ seller: margin, sellerType: "dealer", dealerName: "Margin Cars OÜ", dealerRegistryCode: "87654321", extra: { vat_treatment: "margin_scheme" } });
    const priv = await createAuction({ seller: await createUser({ role: "seller" }) });

    await page.goto(`/auctions/${withVat.id}`);
    await expect(page.locator("[data-vat-treatment]")).toHaveText("Price includes VAT");
    await expect(page.getByRole("region", { name: "Seller" })).toContainText("Business: Demo Motors OÜ");
    await expect(page.getByRole("region", { name: "Seller" })).toContainText("Registry code 12345678");

    await page.goto(`/auctions/${withMargin.id}`);
    await expect(page.locator("[data-vat-treatment]")).toHaveText("Margin scheme (VAT not shown separately)");
    await expect(page.getByRole("region", { name: "Seller" })).toContainText("Business: Margin Cars OÜ");
    await expect(page.getByRole("region", { name: "Seller" })).not.toContainText("Business seller");

    await page.goto(`/auctions/${priv.id}`);
    await expect(page.locator("[data-vat-treatment]")).toHaveCount(0);
    await expectAccessible(page, "Auction page: business listing");
  });

  test("buyers are private persons: the bidding terms say so", async ({ page }) => {
    await page.goto("/terms/bidding");
    await expect(page.getByText("You bid and buy as a private person.")).toBeVisible();
  });
});

test.describe("premium seat invoice for a business", () => {
  test.skip(({ isMobile }) => isMobile, "payments run once");
  test.beforeAll(async () => {
    await service().from("site_settings").upsert([
      { key: "premium_seat_price_eur", value: 29 },
      { key: "premium_seat_limit", value: 50 },
    ]);
  });
  test.afterAll(async () => {
    await service().from("site_settings").upsert([
      { key: "premium_seat_price_eur", value: 29 },
      { key: "premium_seat_limit", value: 5 },
    ]);
  });

  async function buySeatAs(page: Page, seller: TestUser, context: Parameters<typeof signIn>[0]) {
    const a = await createAuction({ seller, startsAt: iso(-DAY), endsAt: iso(2 * DAY) });
    await signIn(context, seller);
    const intent = await page.request.post("/api/premium-seat/intent", { data: { auctionId: a.id } });
    expect(intent.status()).toBe(200);
    const { clientSecret } = (await intent.json()) as { clientSecret: string };
    const pi = clientSecret.replace(/_secret_.*$/, "");
    markPaidInBrowser(pi);
    expect((await page.request.post("/api/premium-seat/confirm", { data: { paymentIntentId: pi } })).status()).toBe(200);
    const { data: purchase } = await service().from("premium_seat_purchases").select("id").eq("auction_id", a.id).single();
    const { data: invoice } = await service().from("invoices").select("*").eq("buyer_payment_id", purchase!.id).eq("kind", "invoice").single();
    return { invoice: invoice as Record<string, unknown> & { details: Record<string, unknown> & { buyer: Record<string, unknown> } }, auctionId: a.id, page };
  }

  test("a VIES-valid VAT number in another EU country: 0% VAT with the reverse-charge note, same amount charged; Estonian, invalid or no number: as today", async ({ page, context }) => {
    const de = await createUser({ role: "seller" });
    await createBusinessProfile(de, { country: "DE", vatNumber: "DE123456781", vatStatus: "valid", companyName: "Demo Motors GmbH" });
    const { invoice } = await buySeatAs(page, de, context);
    expect(invoice).toMatchObject({ total_cents: 2900, net_cents: 2900, vat_cents: 0, vat_country: "DE" });
    expect(Number(invoice.vat_rate)).toBe(0);
    expect(invoice.details).toMatchObject({ reverseCharge: true, buyer: { name: "Demo Motors GmbH", vatNumber: "DE123456781" } });
    // The PDF is generated for the seller (the note and the 0% line are drawn from these details).
    const link = await (async () => {
      await page.goto("/account/listings");
      return page.getByRole("link", { name: /^Invoice BID-\d{4}-\d{5} \(PDF\)$/ }).first().getAttribute("href");
    })();
    const pdf = await page.request.get(link!);
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()["content-type"]).toBe("application/pdf");

    for (const o of [
      { country: "EE", vatNumber: "EE123456781", vatStatus: "valid" as const },
      { country: "DE", vatNumber: "DE123456780", vatStatus: "invalid" as const },
      { country: "DE", vatNumber: null, vatStatus: null },
    ]) {
      await context.clearCookies();
      const s = await createUser({ role: "seller" });
      await createBusinessProfile(s, o);
      const { invoice: inv } = await buySeatAs(page, s, context);
      expect(inv).toMatchObject({ total_cents: 2900, vat_country: "EE" });
      expect(Number(inv.vat_rate)).toBe(24);
      expect(inv.details.reverseCharge).toBeUndefined();
    }
  });
});
