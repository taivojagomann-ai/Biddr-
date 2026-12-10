// Area 39: reporting a listing (Terms and Conditions section 14, migration 0048).
// - Anyone can report from the listing page; signed-out visitors give an email address.
// - One open report per person and listing; a limit per hour.
// - Reports are private: other members can't read them.
import { test, expect, signIn } from "../support/fixtures";
import { createAuction, createUser, service } from "../support/factory";
import { APP_URL } from "../support/env";
import { userDb } from "../support/supabase";

test.skip(({ isMobile }) => isMobile, "covered on desktop");

const post = (body: Record<string, unknown>, ip = "203.0.113.7") =>
  fetch(`${APP_URL}/api/listing-reports`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body) });

test.describe("report this listing", () => {
  test("a signed-out visitor reports with an email address; the report is saved", async ({ page }) => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, status: "live" });
    await page.goto(`/auctions/${a.id}`);
    await page.getByRole("button", { name: "Report this listing" }).click();
    await page.getByRole("radio", { name: "The vehicle may be stolen" }).check();
    await page.getByLabel("Explain what you found").fill("The VIN in the photos does not match the one in the listing.");
    await page.getByLabel("Your email").fill("reporter@example.com");
    await page.getByRole("button", { name: "Send report" }).click();
    await expect(page.getByRole("status").filter({ hasText: "We'll review your report" })).toBeVisible();
    const { data } = await service().from("listing_reports").select("reason, status, reporter_email, reporter_id").eq("auction_id", a.id);
    expect(data).toEqual([{ reason: "stolen_vehicle", status: "open", reporter_email: "reporter@example.com", reporter_id: null }]);
  });

  test("a signed-in member needs no email: the account address is used", async ({ page, context }) => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, status: "live" });
    const member = await createUser();
    await signIn(context, member);
    await page.goto(`/auctions/${a.id}`);
    await page.getByRole("button", { name: "Report this listing" }).click();
    await expect(page.getByLabel("Your email")).toHaveCount(0);
    await page.getByRole("radio", { name: "Illegal content" }).check();
    await page.getByLabel("Explain what you found").fill("The description offers something that is not legal to sell.");
    await page.getByRole("button", { name: "Send report" }).click();
    await expect(page.getByRole("status").filter({ hasText: "We'll review your report" })).toBeVisible();
    const { data } = await service().from("listing_reports").select("reporter_id, reporter_email").eq("auction_id", a.id).single();
    expect(data?.reporter_id).toBe(member.id);
    expect(data?.reporter_email).toBe(member.email.toLowerCase());
  });

  test("checks: too short, no email, a second open report, the hourly limit", async () => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, status: "live" });
    const ok = { auctionId: a.id, reason: "other", explanation: "This is a long enough explanation of the problem.", email: "second@example.com" };
    expect((await post({ ...ok, explanation: "short" }, "198.51.100.1")).status).toBe(400);
    expect((await post({ ...ok, email: undefined }, "198.51.100.1")).status).toBe(400);
    expect((await post(ok, "198.51.100.1")).status).toBe(200);
    expect((await post(ok, "198.51.100.1")).status).toBe(409);

    const limited = "198.51.100.2";
    for (let i = 0; i < 5; i++) {
      const other = await createAuction({ seller, status: "live" });
      expect((await post({ ...ok, auctionId: other.id, email: `r${i}@example.com` }, limited)).status).toBe(200);
    }
    const last = await createAuction({ seller, status: "live" });
    expect((await post({ ...ok, auctionId: last.id, email: "r9@example.com" }, limited)).status).toBe(429);
  });

  test("a draft listing can't be reported, and other members can't read reports", async () => {
    const seller = await createUser({ role: "seller" });
    const draft = await createAuction({ seller, status: "draft" });
    expect((await post({ auctionId: draft.id, reason: "other", explanation: "This is a long enough explanation.", email: "d@example.com" }, "198.51.100.3")).status).toBe(404);

    const a = await createAuction({ seller, status: "live" });
    expect((await post({ auctionId: a.id, reason: "other", explanation: "This is a long enough explanation.", email: "e@example.com" }, "198.51.100.4")).status).toBe(200);
    const stranger = await createUser();
    const rows = await (await userDb(stranger.email)).from("listing_reports").select("id");
    expect(rows.data ?? []).toHaveLength(0);
  });
});
