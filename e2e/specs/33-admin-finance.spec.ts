// Area 33: Admin → Finance. Revenue (from the invoices, credit notes subtracted) and costs
// (the API costs Biddr records, and Stripe's fees read from Stripe's balance transactions)
// for one month or a period of months, on the page and as a CSV. Admins only.
// Stripe is lib/stripe-sim.ts here: known fees in March 2021, a failure in April 2021.
import { test, expect, signIn } from "../support/fixtures";
import { createUser, service } from "../support/factory";

const MARCH = "2021-03";
const at = (month: number, day: number) => new Date(Date.UTC(2021, month - 1, day, 12)).toISOString();
const USD_TO_EUR = 0.92;
const eur = (n: number) => new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

// What the test writes (API costs) and what the Stripe simulation returns, in March 2021.
const ANTHROPIC_EUR = 2 * USD_TO_EUR; // $1.25 + $0.75
const VISION_EUR = 0.5 * USD_TO_EUR;
const ASSISTANT_EUR = 0.5;
const STRIPE_PAYMENTS = 22.75 + 0.65;
const STRIPE_REFUNDS = -0.15;
const STRIPE_SERVICES = 1.5;
const MARCH_TOTAL = ANTHROPIC_EUR + VISION_EUR + ASSISTANT_EUR + STRIPE_PAYMENTS + STRIPE_REFUNDS + STRIPE_SERVICES;
// February 2021: one API cost only.
const FEB_TOTAL = 1 * USD_TO_EUR;

test.describe("admin finance", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(({ isMobile }) => isMobile, "data checks; the phone layout is covered by the a11y suite");

  let chat = "";
  test.beforeAll(async () => {
    const db = service();
    // Clean slate for early 2021 (re-runs), then the test's own costs.
    await db.from("listing_check_costs").delete().gte("created_at", at(1, 1)).lt("created_at", at(6, 1));
    // The chat is dated today: spec 32's 90-day purge would otherwise delete it mid-run.
    chat = crypto.randomUUID();
    await db.from("support_chats").insert({ id: chat, visitor_hash: "e".repeat(64) });
    const costs = await db.from("listing_check_costs").insert([
      { provider: "anthropic", purpose: "e2e-finance", cost_usd: 1.25, created_at: at(3, 3) },
      { provider: "anthropic", purpose: "e2e-finance", cost_usd: 0.75, created_at: at(3, 28) },
      { provider: "google_vision", purpose: "e2e-finance", cost_usd: 0.5, created_at: at(3, 10) },
      { provider: "anthropic", purpose: "e2e-finance", cost_usd: 1, created_at: at(2, 14) },
    ]);
    expect(costs.error).toBeNull();
    const answers = await db.from("support_chat_messages").insert([
      { chat_id: chat, role: "assistant", content: "a", cost_eur: 0.3, created_at: at(3, 4) },
      { chat_id: chat, role: "assistant", content: "b", cost_eur: 0.2, created_at: at(3, 5) },
    ]);
    expect(answers.error).toBeNull();
  });
  test.afterAll(async () => {
    const db = service();
    await db.from("listing_check_costs").delete().eq("purpose", "e2e-finance");
    if (chat) await db.from("support_chats").delete().eq("id", chat);
  });

  test("non-admins get neither the page nor the CSV", async ({ page, context }) => {
    await signIn(context, await createUser());
    expect((await page.request.get(`/api/admin/finance?from=${MARCH}&to=${MARCH}`)).status()).toBe(404);
    expect((await page.goto(`/admin/finance?from=${MARCH}&to=${MARCH}`))?.status()).toBe(404);
  });

  test("one month: API costs in euros and Stripe's fees by kind; the CSV has the same numbers", async ({ page, context, seed }) => {
    await signIn(context, seed.admin);
    await page.goto(`/admin/finance?from=${MARCH}&to=${MARCH}`);
    await expect(page.getByRole("heading", { level: 2, name: "March 2021" })).toBeVisible();
    await expect(page.getByLabel("From", { exact: true })).toHaveValue(MARCH);
    await expect(page.getByLabel("To", { exact: true })).toHaveValue(MARCH);
    await expect(page.getByRole("heading", { name: "By month" })).toHaveCount(0);

    const row = (key: string) => page.locator(`[data-finance-cost="${key}"]`);
    const count = (key: string) => row(key).getByRole("cell").first();
    await expect(row("listing_checks_anthropic")).toContainText("$2.00");
    await expect(row("listing_checks_anthropic")).toContainText(eur(ANTHROPIC_EUR));
    await expect(count("listing_checks_anthropic")).toHaveText("2");
    await expect(row("listing_checks_vision")).toContainText(eur(VISION_EUR));
    await expect(row("support_assistant")).toContainText(eur(ASSISTANT_EUR));
    await expect(row("stripe_payments")).toContainText(eur(STRIPE_PAYMENTS));
    await expect(count("stripe_payments")).toHaveText("2");
    await expect(row("stripe_refunds_disputes")).toContainText(eur(STRIPE_REFUNDS));
    await expect(row("stripe_services")).toContainText(eur(STRIPE_SERVICES));
    await expect(page.locator('[data-finance="costs"]')).toHaveText(eur(MARCH_TOTAL));
    await expect(page.locator('[data-finance="revenue"]')).toHaveText("€0.00");
    await expect(page.locator('[data-finance="result"]')).toHaveText(eur(-MARCH_TOTAL));
    // The fee in dollars isn't added to the euros, and the page says so.
    await expect(page.getByText("Stripe fees in USD aren't included")).toBeVisible();
    await expect(page.locator("[data-finance-stripe-error]")).toHaveCount(0);

    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Download CSV" }).click();
    expect((await download).suggestedFilename()).toBe(`biddr-finance-${MARCH}.csv`);
    const lines = (await (await page.request.get(`/api/admin/finance?from=${MARCH}&to=${MARCH}`)).text()).trim().split("\r\n");
    expect(lines[0]).toBe("Month,Section,Item,Count,Net (EUR),VAT (EUR),Total (EUR),Recorded amount,Recorded currency");
    expect(lines).toContain(`${MARCH},Cost,Fake-listing checks: Claude (Anthropic),2,${ANTHROPIC_EUR.toFixed(4)},,${ANTHROPIC_EUR.toFixed(4)},2.0000,USD`);
    expect(lines).toContain(`${MARCH},Cost,Stripe: card payment fees,2,23.4000,,23.4000,23.4000,EUR`);
    expect(lines).toContain(`${MARCH},Cost,Stripe: services (Identity checks and others),1,1.5000,,1.5000,1.5000,EUR`);
    expect(lines).toContain(`${MARCH},Cost,Total costs,,${MARCH_TOTAL.toFixed(4)},,${MARCH_TOTAL.toFixed(4)},,`);
    expect(lines).toContain(`${MARCH},Result,Revenue without VAT minus costs,,${(-MARCH_TOTAL).toFixed(2)},,,,`);
    expect(lines).toContain(",Note,Stripe fees in USD not included,,,,,,");
    // The older ?month= link still works.
    expect(await (await page.request.get(`/api/admin/finance?month=${MARCH}`)).text()).toBe(lines.join("\r\n") + "\r\n");
  });

  test("a longer period: totals, a row per month and per-month CSV rows", async ({ page, context, seed }) => {
    await signIn(context, seed.admin);
    await page.goto("/admin/finance?from=2021-01&to=2021-03");
    await expect(page.getByRole("heading", { level: 2, name: "January 2021 – March 2021" })).toBeVisible();
    const months = page.locator("[data-finance-month]");
    await expect(months).toHaveCount(3);
    await expect(page.locator('[data-finance-month="2021-02"]')).toContainText(eur(FEB_TOTAL));
    await expect(page.locator('[data-finance-month="2021-03"]')).toContainText(eur(MARCH_TOTAL));
    await expect(page.locator('[data-finance="costs"]')).toHaveText(eur(FEB_TOTAL + MARCH_TOTAL));
    // A month links to its own view.
    await page.getByRole("link", { name: "February 2021" }).click();
    await expect(page).toHaveURL(/from=2021-02&to=2021-02/);

    const csv = (await (await page.request.get("/api/admin/finance?from=2021-01&to=2021-03")).text()).trim().split("\r\n");
    expect(csv).toContain(`2021-02,Cost,Total costs,,${FEB_TOTAL.toFixed(4)},,${FEB_TOTAL.toFixed(4)},,`);
    expect(csv).toContain(`2021-01,Cost,Total costs,,0.0000,,0.0000,,`);
    expect(csv).toContain(`2021-01 to 2021-03,Cost,Total costs,,${(FEB_TOTAL + MARCH_TOTAL).toFixed(4)},,${(FEB_TOTAL + MARCH_TOTAL).toFixed(4)},,`);

    // From after To is swapped; a future end falls back to the current month.
    await page.goto("/admin/finance?from=2021-03&to=2021-01");
    await expect(page.getByLabel("From", { exact: true })).toHaveValue("2021-01");
    await page.goto("/admin/finance?from=2999-01&to=2999-02");
    const current = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Tallinn" }).format(new Date()).slice(0, 7);
    await expect(page.getByLabel("To", { exact: true })).toHaveValue(current);
  });

  test("when Stripe can't be reached, the page says so and leaves Stripe's fees out; the rest still shows", async ({ page, context, seed }) => {
    await signIn(context, seed.admin);
    await page.goto("/admin/finance?from=2021-03&to=2021-04");
    await expect(page.locator("[data-finance-stripe-error]")).toContainText("Stripe's fees couldn't be loaded");
    await expect(page.locator('[data-finance-cost="stripe_payments"]')).toContainText("Not loaded");
    const apiOnly = ANTHROPIC_EUR + VISION_EUR + ASSISTANT_EUR;
    await expect(page.locator('[data-finance="costs"]')).toHaveText(eur(apiOnly));
    const csv = await (await page.request.get("/api/admin/finance?from=2021-03&to=2021-04")).text();
    expect(csv).toContain("Stripe fees not included: they couldn't be loaded");
  });

  test("this month: the revenue lines add up to the total", async ({ page, context, seed }) => {
    await signIn(context, seed.admin);
    await page.goto("/admin/finance");
    const current = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Tallinn" }).format(new Date()).slice(0, 7);
    await expect(page.getByLabel("From", { exact: true })).toHaveValue(current);
    const csv = (await (await page.request.get(`/api/admin/finance?from=${current}&to=${current}`)).text()).split("\r\n");
    const total = (item: string) => {
      const l = csv.find((x) => x.startsWith(`${current},Revenue,${item},`))!;
      return Number(l.split(",").slice(-3)[0]);
    };
    expect(Math.abs(total("Buyer's premiums") + total("Premium seats") - total("Total revenue"))).toBeLessThan(0.005);
  });
});
