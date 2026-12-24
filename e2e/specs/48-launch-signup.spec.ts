// Area 48: the launch list on the pre-launch Coming soon page (DECISIONS.md point 44). Runs against the second app
// server (the gate is on, no preview cookie).
// - The form works without leaving the page; success and errors are announced (aria-live).
// - A signup is stored (one row per address, case-insensitive), and one email goes to hello@biddr.org; nothing goes to the visitor.
// - A bad address is refused; the honeypot stores nothing; 5 tries per visitor per hour; the route is closed while the gate is off.
import { randomInt, randomUUID } from "node:crypto";
import { test, expect, expectAccessible } from "../support/fixtures";
import { APP_URL, GATE_URL } from "../support/env";
import { service } from "../support/factory";
import { emailsTo, latestEmail } from "../support/mail";

test.skip(({ isMobile }) => isMobile, "no phone-specific behaviour: runs once (the layout is checked in spec 47)");

const fakeIp = () => `10.${randomInt(1, 250)}.${randomInt(1, 250)}.${randomInt(1, 250)}`;
const fresh = () => `signup-${randomUUID().slice(0, 8)}@example.com`;
const stored = async (email: string) => (await service().from("launch_signups").select("email").eq("email", email.toLowerCase())).data ?? [];

test.describe("the launch list", () => {
  test.use({ baseURL: GATE_URL, storageState: { cookies: [], origins: [] } });

  test("the form stores the address and tells the owner, without leaving the page", async ({ page }) => {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": fakeIp() });
    const email = fresh();
    const before = new Date(Date.now() - 2000);
    await page.goto("/");
    await page.getByRole("link", { name: "Join the launch list" }).click();
    await expect(page).toHaveURL(`${GATE_URL}/#notify`);
    const input = page.getByLabel("Email address");
    await expect(page.getByText("We only use your email to tell you when Biddr opens. Unsubscribe anytime.")).toBeVisible();
    await input.fill(email.toUpperCase());
    await page.getByRole("button", { name: "Notify me" }).click();
    await expect(page.getByText("Thanks! We'll email you when Biddr opens.")).toBeVisible();
    await expect(page.locator("#notify-status")).toHaveAttribute("aria-live", "polite");
    await expect(input).toHaveValue("");
    await expect(page).toHaveURL(`${GATE_URL}/#notify`);
    await expectAccessible(page, "Coming soon after a signup");
    expect(await stored(email)).toHaveLength(1);
    const mail = await latestEmail("hello@biddr.org", before);
    expect(mail.text).toContain(email);
    expect(mail.text).toContain("New launch list signup");
    // Nothing goes to the visitor.
    expect(await emailsTo(email)).toHaveLength(0);
  });

  test("the same address twice is stored once and tells the owner once", async ({ request }) => {
    const headers = { "x-forwarded-for": fakeIp() };
    const email = fresh();
    for (const e of [email, email.toUpperCase()]) expect((await request.post(`${GATE_URL}/api/launch-signup`, { data: { email: e }, headers })).status()).toBe(200);
    expect(await stored(email)).toHaveLength(1);
    await latestEmail("hello@biddr.org", new Date(Date.now() - 5000));
    const told = (await emailsTo("hello@biddr.org")).filter((m) => m.Text.includes(email));
    expect(told).toHaveLength(1);
  });

  test("a bad address is refused with a clear message", async ({ page }) => {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": fakeIp() });
    await page.goto("/");
    await page.getByLabel("Email address").fill("not-an-email");
    await page.getByRole("button", { name: "Notify me" }).click();
    await expect(page.locator("#notify-status")).toHaveText("Enter a valid email address.");
    await expect(page.getByLabel("Email address")).toHaveAttribute("aria-invalid", "true");
    await expectAccessible(page, "Coming soon with an error");
  });

  test("the honeypot: a filled hidden field looks like a success and stores nothing", async ({ request }) => {
    const email = fresh();
    const res = await request.post(`${GATE_URL}/api/launch-signup`, { data: { email, website: "http://spam.example" }, headers: { "x-forwarded-for": fakeIp() } });
    expect(res.status()).toBe(200);
    expect(await stored(email)).toHaveLength(0);
  });

  test("5 tries per visitor per hour; the sixth is refused", async ({ request }) => {
    const headers = { "x-forwarded-for": fakeIp() };
    for (let i = 0; i < 5; i++) expect((await request.post(`${GATE_URL}/api/launch-signup`, { data: { email: fresh() }, headers })).status()).toBe(200);
    const sixth = await request.post(`${GATE_URL}/api/launch-signup`, { data: { email: fresh() }, headers });
    expect(sixth.status()).toBe(429);
    expect((await sixth.json()).error).toBe("Too many tries. Please try again in an hour.");
    // Another visitor is not affected.
    expect((await request.post(`${GATE_URL}/api/launch-signup`, { data: { email: fresh() }, headers: { "x-forwarded-for": fakeIp() } })).status()).toBe(200);
  });

  test("nobody can read the list from the browser", async ({ request }) => {
    const { ANON_KEY, SUPABASE_URL } = await import("../support/env");
    const res = await request.get(`${SUPABASE_URL}/rest/v1/launch_signups?select=email`, { headers: { apikey: ANON_KEY, authorization: `Bearer ${ANON_KEY}` } });
    expect([401, 403, 404]).toContain(res.status());
  });
});

test.describe("with the gate off", () => {
  test("the route does not exist", async ({ request }) => {
    expect((await request.post(`${APP_URL}/api/launch-signup`, { data: { email: fresh() } })).status()).toBe(404);
  });
});
