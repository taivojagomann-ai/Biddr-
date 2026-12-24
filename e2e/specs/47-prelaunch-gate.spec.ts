// Area 47: the pre-launch gate (DECISIONS.md point 34). A second app server (port 3101, same build) runs with
// PRELAUNCH_MODE=on and PRELAUNCH_PASSWORD; the normal server (port 3100) has the gate off.
// - Without the cookie: "/" shows Coming soon, every other page (the legal pages too) redirects to "/" (302); the exempt routes work.
// - /test: the right password gives a 30-day secure, httpOnly, SameSite=Lax cookie; a wrong one doesn't; 10 wrong tries an hour per visitor.
// - With access: the site works, but is still noindex, robots.txt disallows everything and Google Analytics doesn't load (the team is never counted).
// - Without the cookie (the public): the cookie choice shows (no Cookie Policy link, that page is closed) and Google Analytics loads only after Accept.
// - "Leave preview" clears the cookie. PRELAUNCH_MODE off (the normal server) means no gate at all.
import { randomInt } from "node:crypto";
import { test, expect, expectAccessible, expectNoHorizontalScroll } from "../support/fixtures";
import { APP_URL, CRON_SECRET, GATE_PASSWORD, GATE_URL } from "../support/env";

test.skip(({ isMobile }) => isMobile, "the gate has no phone-specific behaviour: runs once (the layout is checked at 320 px)");

const HEADLINE = "Not every great car has a perfect past";
const fakeIp = () => `10.${randomInt(1, 250)}.${randomInt(1, 250)}.${randomInt(1, 250)}`;

test.describe("with the gate on", () => {
  test.use({ baseURL: GATE_URL });

  test("without the cookie, / shows Coming soon and nothing else of the site", async ({ page }) => {
    const res = await page.goto("/");
    expect(res?.status()).toBe(200);
    await expect(page).toHaveURL(`${GATE_URL}/`);
    await expect(page.getByRole("heading", { level: 1, name: HEADLINE })).toBeVisible();
    await expect(page.getByText("Discover a new kind of car auction. Biddr brings rebuilt, restored and distinctive vehicles to buyers across Europe.")).toBeVisible();
    await expect(page.getByText("Coming soon", { exact: true })).toBeVisible();
    await expect(page.getByRole("img", { name: "A dark green classic coupé in a dim workshop with tall windows" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Join the launch list" })).toHaveAttribute("href", "#notify");
    await expect(page.getByRole("heading", { level: 2, name: "Be there from the beginning" })).toBeVisible();
    for (const text of ["Cars with a story", "Built for Europe", "Be among the first"]) await expect(page.getByText(text, { exact: true })).toBeVisible();
    // The header holds only the logo; the footer has the logo too.
    await expect(page.locator("header a, header button")).toHaveCount(1);
    await expect(page.getByRole("link", { name: /Biddr.*home/ })).toHaveCount(2);
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", /Discover a new kind of car auction/);
    await expect(page.locator('a[href^="mailto:"]')).toHaveCount(0);
    // No legal links while the legal pages still hold placeholders.
    for (const href of ["/terms", "/terms/bidding", "/privacy", "/cookies"]) await expect(page.locator(`a[href="${href}"]`)).toHaveCount(0);
    // No orange test banner for the public, even though this build runs Stripe test keys.
    await expect(page.getByText("Test environment – payments are not real")).toHaveCount(0);
    // No menu, no listings, no help button.
    await expect(page.getByRole("link", { name: "Cookie Policy" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "How it works" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Help/ })).toHaveCount(0);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, nofollow");
    await expect(page).toHaveTitle("Biddr: Coming soon");
    await expectAccessible(page, "Coming soon");
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await expectNoHorizontalScroll(page, `Coming soon at ${width} px`);
    }
  });

  test("every other page redirects to / with a 302", async ({ request }) => {
    for (const path of ["/login", "/how-it-works", "/about", "/auctions/00000000-0000-4000-8000-000000000000", "/sell", "/admin", "/account/setup", "/coming-soon", "/cookies", "/terms", "/terms/bidding", "/privacy", "/bidding-terms", "/TERMS"]) {
      const res = await request.get(`${GATE_URL}${path}`, { maxRedirects: 0 });
      expect(res.status(), path).toBe(302);
      expect(new URL(res.headers().location!, GATE_URL).pathname, path).toBe("/");
    }
    // Programs calling the site's own API get a plain 404, not a redirect.
    expect((await request.get(`${GATE_URL}/api/invoices/x`, { maxRedirects: 0 })).status()).toBe(404);
  });

  test("the exempt routes work without the cookie", async ({ page, request }) => {
    // The launch list form's route is open (and only that one): an empty POST gets its own answer, not the gate's 404.
    expect((await request.post(`${GATE_URL}/api/launch-signup`, { data: { email: "" }, headers: { "x-forwarded-for": fakeIp() } })).status()).toBe(400);
    for (const [path, heading] of [["/test", /Preview/]] as const) {
      const res = await page.goto(path);
      expect(res?.status(), path).toBe(200);
      await expect(page).toHaveURL(`${GATE_URL}${path}`);
      await expect(page.getByRole("heading", { level: 1 }).first(), path).toHaveText(heading);
    }
    const robots = await request.get(`${GATE_URL}/robots.txt`);
    expect(robots.status()).toBe(200);
    expect(await robots.text()).toMatch(/Disallow: \/\s*$/m);
    expect((await request.get(`${GATE_URL}/icon.png`)).status()).toBe(200);
    // Stripe's webhook and the scheduled jobs reach their own checks (a missing signature / secret), not the gate.
    expect((await request.post(`${GATE_URL}/api/stripe/webhook`, { data: "{}" })).status()).toBe(400);
    for (const job of ["/api/stripe/release", "/api/stripe/settle", "/api/email/send", "/api/reports/purge", "/api/cancellations/process"]) {
      const res = await request.get(`${GATE_URL}${job}`, { maxRedirects: 0 });
      expect([401, 405], job).toContain(res.status());
    }
    const done = await request.get(`${GATE_URL}/api/stripe/release`, { headers: { authorization: `Bearer ${CRON_SECRET}` }, maxRedirects: 0 });
    expect(done.status()).not.toBe(302);
    expect(done.status()).not.toBe(404);
    // Sign-in callbacks (Supabase) are reachable: this one answers with its own redirect to the login page.
    const cb = await request.get(`${GATE_URL}/auth/callback`, { maxRedirects: 0 });
    expect(cb.headers().location ?? "").toContain("/login");
  });

  test("a wrong password is refused and gives no access", async ({ page, context }) => {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": fakeIp() });
    await page.goto("/test");
    await page.getByLabel("Password").fill("not-the-password");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.locator("#preview-error")).toHaveText("That password is not right.");
    expect((await context.cookies()).find((c) => c.name === "biddr_preview")).toBeUndefined();
    await expectAccessible(page, "Preview page with an error");
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1, name: HEADLINE })).toBeVisible();
  });

  test("ten wrong tries an hour per visitor; the eleventh is refused even with the right password", async ({ page, context }) => {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": fakeIp() });
    await page.goto("/test");
    for (let i = 0; i < 10; i++) {
      await page.getByLabel("Password").fill(`wrong-${i}`);
      await page.getByRole("button", { name: "Continue" }).click();
      await expect(page.locator("#preview-error")).toHaveText("That password is not right.");
    }
    await page.getByLabel("Password").fill(GATE_PASSWORD);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.locator("#preview-error")).toHaveText("Too many tries. Try again in an hour.");
    expect((await context.cookies()).find((c) => c.name === "biddr_preview")).toBeUndefined();
  });

  test("the right password gives a 30-day cookie and the site; Leave preview takes it away", async ({ page, context }) => {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": fakeIp() });
    await page.goto("/test");
    await expectAccessible(page, "Preview page");
    await page.getByLabel("Password").fill(GATE_PASSWORD);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page).toHaveURL(`${GATE_URL}/`);

    const cookie = (await context.cookies()).find((c) => c.name === "biddr_preview")!;
    expect(cookie).toBeTruthy();
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.secure).toBe(true);
    expect(cookie.sameSite).toBe("Lax");
    const days = (cookie.expires - Date.now() / 1000) / 86_400;
    expect(days).toBeGreaterThan(29);
    expect(days).toBeLessThan(31);

    // Behind /test the banner is as before (test keys in this build).
    await expect(page.getByText("Test environment – payments are not real")).toBeVisible();
    // The real site: the home page, the menu, other pages.
    await expect(page.getByRole("heading", { level: 1, name: HEADLINE })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Cookie Policy" })).toBeVisible();
    expect((await page.goto("/login"))?.status()).toBe(200);
    await expect(page).toHaveURL(`${GATE_URL}/login`);
    // With the cookie the legal pages open, still noindex.
    for (const [path, heading] of [["/terms", /Terms and Conditions/], ["/terms/bidding", /Bidding/], ["/privacy", /Privacy/], ["/cookies", /Cookie/]] as const) {
      expect((await page.goto(path))?.status(), path).toBe(200);
      await expect(page).toHaveURL(`${GATE_URL}${path}`);
      await expect(page.getByRole("heading", { level: 1 }).first(), path).toHaveText(heading);
      await expect(page.locator('meta[name="robots"]'), path).toHaveAttribute("content", "noindex, nofollow");
    }
    // /test has nothing left to do: back to /.
    await page.goto("/test");
    await expect(page).toHaveURL(`${GATE_URL}/`);

    // Still noindex, nothing for crawlers, no analytics, no cookie choice.
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, nofollow");
    expect(await (await context.request.get(`${GATE_URL}/robots.txt`)).text()).toMatch(/Disallow: \/\s*$/m);
    await expect(page.locator('script[src*="googletagmanager"]')).toHaveCount(0);
    await expect(page.locator("[data-cookie-banner]")).toHaveCount(0);

    await page.getByRole("button", { name: "Leave preview" }).click();
    await expect(page).toHaveURL(`${GATE_URL}/`);
    expect((await context.cookies()).find((c) => c.name === "biddr_preview")).toBeUndefined();
    await expect(page.getByRole("heading", { level: 1, name: HEADLINE })).toBeVisible();
  });

  test("a cookie that is made up or has expired gives no access", async ({ context, request }) => {
    await context.addCookies([{ name: "biddr_preview", value: `${Math.floor(Date.now() / 1000) + 99_999}.${"0".repeat(64)}`, url: GATE_URL }]);
    const res = await context.request.get(`${GATE_URL}/login`, { maxRedirects: 0 });
    expect(res.status()).toBe(302);
    expect((await request.get(`${GATE_URL}/login`, { maxRedirects: 0 })).status()).toBe(302);
  });
});

test.describe("analytics while the gate is on (the public)", () => {
  test.use({ baseURL: GATE_URL, storageState: { cookies: [], origins: [] } });
  const GOOGLE = /googletagmanager\.com|google-analytics\.com/;

  test("the public gets the cookie choice on Coming soon; Google loads only after Accept; no Cookie Policy link", async ({ page, context }) => {
    const hits: string[] = [];
    await context.route(GOOGLE, (r) => {
      hits.push(r.request().url());
      return r.fulfill({ status: 200, contentType: "text/javascript", body: "" });
    });
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1, name: HEADLINE })).toBeVisible();
    const banner = page.locator("[data-cookie-banner]");
    await expect(banner).toBeVisible();
    await expect(banner.getByRole("link")).toHaveCount(0);
    await expect(banner.getByRole("button", { name: "Reject" })).toBeVisible();
    await expectAccessible(page, "Coming soon with the cookie choice");
    expect(hits).toEqual([]);
    await banner.getByRole("button", { name: "Accept" }).click();
    await expect(banner).toBeHidden();
    await expect.poll(() => hits.length).toBeGreaterThan(0);
    expect(hits[0]).toContain("googletagmanager.com/gtag/js?id=");
    // The choice can be changed from the bottom of the page.
    await page.getByRole("button", { name: "Cookie settings" }).click();
    await expect(banner).toBeVisible();
    await banner.getByRole("button", { name: "Reject" }).click();
    expect((await context.cookies()).find((c) => c.name === "biddr_consent")?.value).toBe("denied");
  });

  test("Reject keeps Google away", async ({ page, context }) => {
    const hits: string[] = [];
    await context.route(GOOGLE, (r) => {
      hits.push(r.request().url());
      return r.fulfill({ status: 200, contentType: "text/javascript", body: "" });
    });
    await page.goto("/");
    await page.locator("[data-cookie-banner]").getByRole("button", { name: "Reject" }).click();
    await page.reload();
    await expect(page.locator("[data-cookie-banner]")).toBeHidden();
    expect(hits).toEqual([]);
  });
});

test.describe("with PRELAUNCH_MODE off (the normal test server)", () => {
  test("there is no gate", async ({ page, request }) => {
    expect((await page.goto("/login"))?.status()).toBe(200);
    await expect(page).toHaveURL(`${APP_URL}/login`);
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1, name: HEADLINE })).toHaveCount(0);
    // /test and /coming-soon have nothing to do: they go back to /.
    for (const path of ["/test", "/coming-soon"]) {
      const res = await request.get(`${APP_URL}${path}`, { maxRedirects: 0 });
      expect([302, 307, 308], path).toContain(res.status());
      expect(new URL(res.headers().location!, APP_URL).pathname, path).toBe("/");
    }
  });
});
