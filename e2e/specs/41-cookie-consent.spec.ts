// Area 41: cookies and analytics (Privacy Policy section 7), videos load on click.
// - Nothing is requested from Google before a choice and never after Reject.
// - Reject and Accept look the same; Cookie settings can change the choice.
// - The Cookie Policy page is linked from the footer.
// - A YouTube video loads no frame until Play video is pressed.
import { test, expect } from "../support/fixtures";
import { createAuction, createUser, service } from "../support/factory";

// These tests start without a saved choice (the other specs start with "Reject" saved).
test.use({ storageState: { cookies: [], origins: [] } });

const GOOGLE = /googletagmanager\.com|google-analytics\.com/;

test.describe("cookie consent", () => {
  test("no request to Google before a choice; Reject keeps it that way, also after a reload", async ({ page, context }) => {
    const hits: string[] = [];
    await context.route(GOOGLE, (r) => {
      hits.push(r.request().url());
      return r.fulfill({ status: 200, contentType: "text/javascript", body: "" });
    });
    await page.goto("/");
    const banner = page.locator("[data-cookie-banner]");
    await expect(banner).toBeVisible();
    const reject = banner.getByRole("button", { name: "Reject" });
    const accept = banner.getByRole("button", { name: "Accept" });
    // Equal weight: same size and the same look.
    const [rb, ab] = [await reject.boundingBox(), await accept.boundingBox()];
    expect(Math.round(rb!.width)).toBe(Math.round(ab!.width));
    expect(Math.round(rb!.height)).toBe(Math.round(ab!.height));
    expect(await reject.evaluate((e) => e.className)).toBe(await accept.evaluate((e) => e.className));
    expect(hits).toEqual([]);
    // Consent Mode v2 defaults are denied for all four signals.
    const defaults = await page.evaluate(() => (window.dataLayer as unknown as IArguments[]).map((a) => Array.from(a)).find((a) => a[0] === "consent" && a[1] === "default"));
    expect(defaults?.[2]).toMatchObject({ analytics_storage: "denied", ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied" });

    await reject.click();
    await expect(banner).toBeHidden();
    expect((await context.cookies()).find((c) => c.name === "biddr_consent")?.value).toBe("denied");
    await page.reload();
    await expect(page.locator("[data-cookie-banner]")).toBeHidden();
    await page.goto("/auctions");
    expect(hits).toEqual([]);
  });

  test("Accept loads Google Analytics with analytics storage granted and advertising still denied; Cookie settings changes the choice", async ({ page, context }) => {
    const hits: string[] = [];
    await context.route(GOOGLE, (r) => {
      hits.push(r.request().url());
      return r.fulfill({ status: 200, contentType: "text/javascript", body: "" });
    });
    await page.goto("/");
    await page.locator("[data-cookie-banner]").getByRole("button", { name: "Accept" }).click();
    await expect(page.locator("[data-cookie-banner]")).toBeHidden();
    await expect.poll(() => hits.length).toBeGreaterThan(0);
    expect(hits[0]).toContain("googletagmanager.com/gtag/js?id=");
    const updates = await page.evaluate(() => (window.dataLayer as unknown as IArguments[]).map((a) => Array.from(a)).filter((a) => a[0] === "consent" && a[1] === "update").map((a) => a[2]));
    expect(updates.at(-1)).toMatchObject({ analytics_storage: "granted", ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied" });

    // Changing the choice from the footer.
    await page.getByRole("button", { name: "Cookie settings" }).click();
    const panel = page.locator("[data-cookie-banner]");
    await expect(panel).toBeVisible();
    await expect(panel.getByText("analytics accepted")).toBeVisible();
    await panel.getByRole("button", { name: "Reject" }).click();
    expect((await context.cookies()).find((c) => c.name === "biddr_consent")?.value).toBe("denied");
    const after = await page.evaluate(() => (window.dataLayer as unknown as IArguments[]).map((a) => Array.from(a)).filter((a) => a[0] === "consent" && a[1] === "update").map((a) => a[2]));
    expect(after.at(-1)).toMatchObject({ analytics_storage: "denied" });
    // After a reload with "Reject" saved Google is not requested again.
    hits.length = 0;
    await page.reload();
    await page.waitForLoadState("networkidle");
    expect(hits).toEqual([]);
  });

  test("the footer links to the Cookie Policy", async ({ page }) => {
    await page.goto("/");
    // The banner sits over the bottom of the page until a choice is made.
    await page.locator("[data-cookie-banner]").getByRole("button", { name: "Reject" }).click();
    await page.locator("footer").getByRole("link", { name: "Cookie Policy" }).click();
    await expect(page).toHaveURL(/\/cookies$/);
    await expect(page.getByRole("heading", { level: 1, name: "Cookie Policy" })).toBeVisible();
    for (const h of ["1. Necessary cookies", "2. Analytics cookies", "3. Third-party content", "4. Your choice", "5. Contact"]) {
      await expect(page.getByRole("heading", { level: 2, name: h })).toBeVisible();
    }
    await expect(page.getByText(/the support assistant cookie lasts up to 90 days and the cookie choice up to 12 months/)).toBeVisible();
    await expect(page.getByText(/last up to 13 months/)).toBeVisible();
  });

  test("a YouTube video loads nothing until Play video is pressed", async ({ page, context }) => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, status: "live" });
    await service().from("auctions").update({ video_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }).eq("id", a.id);
    const hits: string[] = [];
    await context.route(/youtube(-nocookie)?\.com|ytimg\.com|google\.com/, (r) => {
      hits.push(r.request().url());
      return r.fulfill({ status: 200, contentType: "text/html", body: "<html></html>" });
    });
    await page.goto(`/auctions/${a.id}`);
    // The video sits in the gallery's Video tab (opened by "Watch cold start"); opening the tab loads nothing either.
    await page.getByRole("button", { name: /^Watch cold start/ }).click();
    const placeholder = page.locator("[data-video-placeholder]");
    await expect(placeholder).toBeVisible();
    await expect(page.locator("iframe[src*='youtube']")).toHaveCount(0);
    expect(hits).toEqual([]);
    await placeholder.getByRole("button", { name: "Play video" }).click();
    await expect(page.locator("iframe[src*='youtube-nocookie.com/embed/dQw4w9WgXcQ']")).toHaveCount(1);
    await expect.poll(() => hits.length).toBeGreaterThan(0);
  });
});
