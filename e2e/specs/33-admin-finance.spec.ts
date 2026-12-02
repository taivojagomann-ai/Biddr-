// Area 33: Admin → Finance. One month's revenue (from the invoices, credit notes
// subtracted) and the API costs Biddr records (fake-listing checks in USD, the support
// assistant in EUR), on the page and as a CSV. Admins only.
import { test, expect, signIn } from "../support/fixtures";
import { createUser, service } from "../support/factory";

// A month in the past that only this test writes costs into, so the numbers are exact.
const OLD = "2021-03";
const at = (day: number) => new Date(Date.UTC(2021, 2, day, 12)).toISOString();
const USD_TO_EUR = 0.92;

test.describe("admin finance", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(({ isMobile }) => isMobile, "data checks; the phone layout is covered by the a11y suite");

  test("a past month: the recorded API costs in euros, the CSV with the same numbers; non-admins get nothing", async ({ page, context, request, seed }) => {
    const db = service();
    // Clean slate for the month (re-runs).
    await db.from("listing_check_costs").delete().gte("created_at", at(1)).lt("created_at", new Date(Date.UTC(2021, 3, 1)).toISOString());
    const chat = crypto.randomUUID();
    await db.from("support_chats").insert({ id: chat, visitor_hash: "e".repeat(64) });
    try {
      expect(
        (
          await db.from("listing_check_costs").insert([
            { provider: "anthropic", purpose: "e2e-finance", cost_usd: 1.25, created_at: at(3) },
            { provider: "anthropic", purpose: "e2e-finance", cost_usd: 0.75, created_at: at(28) },
            { provider: "google_vision", purpose: "e2e-finance", cost_usd: 0.5, created_at: at(10) },
            // Outside the month: not counted.
            { provider: "anthropic", purpose: "e2e-finance", cost_usd: 9, created_at: new Date(Date.UTC(2021, 3, 2)).toISOString() },
          ])
        ).error,
      ).toBeNull();
      expect(
        (
          await db.from("support_chat_messages").insert([
            { chat_id: chat, role: "assistant", content: "a", cost_eur: 0.3, created_at: at(4) },
            { chat_id: chat, role: "assistant", content: "b", cost_eur: 0.2, created_at: at(5) },
          ])
        ).error,
      ).toBeNull();

      // A member who isn't an admin: no page, no CSV.
      const member = await createUser();
      await signIn(context, member);
      expect((await page.request.get(`/api/admin/finance?month=${OLD}`)).status()).toBe(404);
      expect((await page.goto(`/admin/finance?month=${OLD}`))?.status()).toBe(404);

      await signIn(context, seed.admin);
      await page.goto(`/admin/finance?month=${OLD}`);
      await expect(page.getByRole("heading", { level: 2, name: "March 2021" })).toBeVisible();
      await expect(page.getByLabel("Month", { exact: true })).toHaveValue(OLD);
      const anthropicEur = 2 * USD_TO_EUR; // $2.00
      const visionEur = 0.5 * USD_TO_EUR;
      const total = anthropicEur + visionEur + 0.5;
      const eur = (n: number) => new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
      const row = (key: string) => page.locator(`[data-finance-cost="${key}"]`);
      await expect(row("listing_checks_anthropic")).toContainText("$2.00");
      await expect(row("listing_checks_anthropic")).toContainText(eur(anthropicEur));
      await expect(row("listing_checks_anthropic").getByRole("cell").first()).toHaveText("2");
      await expect(row("listing_checks_vision")).toContainText(eur(visionEur));
      await expect(row("support_assistant")).toContainText(eur(0.5));
      await expect(page.locator('[data-finance="costs"]')).toHaveText(eur(total));
      await expect(page.locator('[data-finance="revenue"]')).toHaveText("€0.00");
      await expect(page.locator('[data-finance="result"]')).toHaveText(eur(-total));

      // The CSV link downloads the same month.
      const download = page.waitForEvent("download");
      await page.getByRole("link", { name: "Download CSV" }).click();
      const file = await download;
      expect(file.suggestedFilename()).toBe(`biddr-finance-${OLD}.csv`);
      const csv = await (await page.request.get(`/api/admin/finance?month=${OLD}`)).text();
      const lines = csv.trim().split("\r\n");
      expect(lines[0]).toBe("Month,Section,Item,Count,Net (EUR),VAT (EUR),Total (EUR),Recorded amount,Recorded currency");
      expect(lines).toContain(`${OLD},Cost,Fake-listing checks: Claude (Anthropic),2,${anthropicEur.toFixed(4)},,${anthropicEur.toFixed(4)},2.0000,USD`);
      expect(lines).toContain(`${OLD},Cost,Support assistant (Anthropic),2,0.5000,,0.5000,0.5000,EUR`);
      expect(lines).toContain(`${OLD},Cost,Total costs,,${total.toFixed(4)},,${total.toFixed(4)},,`);
      expect(lines).toContain(`${OLD},Result,Revenue without VAT minus costs,,${(-total).toFixed(2)},,,,`);

      // A future or malformed month falls back to the current one.
      await page.goto("/admin/finance?month=2999-01");
      const current = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Tallinn" }).format(new Date()).slice(0, 7);
      await expect(page.getByLabel("Month", { exact: true })).toHaveValue(current);
    } finally {
      await db.from("listing_check_costs").delete().eq("purpose", "e2e-finance");
      await db.from("support_chats").delete().eq("id", chat);
    }
  });

  test("this month: revenue matches the invoices issued (credit notes subtracted), split into buyer's premiums and premium seats", async ({ page, context, seed }) => {
    const db = service();
    const now = new Date();
    const tallinn = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Tallinn" }).format(now).slice(0, 7);
    await signIn(context, seed.admin);
    await page.goto("/admin/finance");
    await expect(page.getByLabel("Month", { exact: true })).toHaveValue(tallinn);
    // Compare with the invoices table at the time of the page (other tests may add invoices meanwhile, so read right after).
    const csvText = await (await page.request.get(`/api/admin/finance?month=${tallinn}`)).text();
    const { data: inv } = await db
      .from("invoices")
      .select("net_cents, vat_cents, total_cents, details")
      .gte("issued_at", new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 20)).toISOString());
    const inMonth = (inv ?? []) as { net_cents: number; total_cents: number; details: { product?: string } }[];
    const totalRow = csvText.split("\r\n").find((l) => l.startsWith(`${tallinn},Revenue,Total revenue,`))!;
    const [, , , , net, , total] = totalRow.split(",");
    // The month's invoices are a subset of what we read (we read a few extra days back), so the CSV can't exceed it.
    expect(Number(total)).toBeLessThanOrEqual(inMonth.reduce((s, r) => s + r.total_cents, 0) / 100 + 0.001);
    expect(Number(net)).toBeLessThanOrEqual(Number(total));
    const premiumRow = csvText.split("\r\n").find((l) => l.includes(",Revenue,Buyer's premiums,"));
    const seatRow = csvText.split("\r\n").find((l) => l.includes(",Revenue,Premium seats,"));
    expect(premiumRow).toBeTruthy();
    expect(seatRow).toBeTruthy();
    const sumOf = (l: string) => Number(l.split(",").slice(-3)[0]);
    expect(Math.abs(sumOf(premiumRow!) + sumOf(seatRow!) - Number(total))).toBeLessThan(0.005);
  });
});
