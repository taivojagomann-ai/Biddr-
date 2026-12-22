// Area 45: the admin area's shared layout (DECISIONS.md point 32): top bar, grouped sidebar, dashboard.
// - Every admin page is reachable from the sidebar; the current one has aria-current="page".
// - Badges show only action items and match the data; the dashboard lists what needs attention.
// - Under 1024 px the sidebar is a drawer. Old /admin?tab=... links still work. Non-admins get 404.
import { test, expect, signIn, expectAccessible } from "../support/fixtures";
import { APP_URL } from "../support/env";
import { createAuction, createUser, service } from "../support/factory";

const INVENTORY: { item: string; href: string; heading: RegExp }[] = [
  { item: "To review", href: "/admin/auctions?tab=review", heading: /^To review/ },
  { item: "Needs a check", href: "/admin/auctions?tab=checks", heading: /^Needs a check/ },
  { item: "Scheduled", href: "/admin/auctions?tab=scheduled", heading: /^Scheduled/ },
  { item: "Live", href: "/admin/auctions?tab=live", heading: /^Live/ },
  { item: "Finished", href: "/admin/auctions?tab=finished", heading: /^Finished/ },
  { item: "Rejected or withdrawn", href: "/admin/auctions?tab=closed", heading: /^Rejected or withdrawn/ },
  { item: "Listing reports", href: "/admin/listing-reports", heading: /Listing reports|reports/i },
  { item: "Premium seats", href: "/admin/premium-seats", heading: /Premium seats/i },
  { item: "Users", href: "/admin/users", heading: /^Users/ },
  { item: "Business profiles", href: "/admin/users#business", heading: /^Users/ },
  { item: "Payments", href: "/admin/payments", heading: /Payments/i },
  { item: "Invoices", href: "/admin/invoices", heading: /Invoices/i },
  { item: "Finance", href: "/admin/finance", heading: /Finance/i },
  { item: "Cancellations", href: "/admin/cancellations", heading: /Cancellations/i },
  { item: "Support chats", href: "/admin/messages?tab=support", heading: /./ },
  { item: "Reported conversations", href: "/admin/messages", heading: /./ },
  { item: "Reports", href: "/admin/reports", heading: /Reports/i },
  { item: "Legal texts", href: "/admin/legal", heading: /Legal/i },
  { item: "Usage and costs", href: "/admin/usage", heading: /^Usage and costs/ },
  { item: "Demo data", href: "/admin/demo-data", heading: /^Demo data/ },
  { item: "Activity log", href: "/admin/activity", heading: /^Activity log/ },
];

const ACTION_BADGES = ["review", "checks", "listingReports", "business", "support", "cancellations"] as const;

test.describe("admin layout, desktop", () => {
  test.skip(({ isMobile }) => isMobile, "the sidebar is shown from 1024px; the drawer is tested on phones");

  test("every admin page is reachable from the sidebar and the current one is marked", async ({ page, context, seed }) => {
    await signIn(context, seed.admin);
    await page.goto("/admin");
    await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
    const nav = page.getByRole("navigation", { name: "Admin" });
    await expect(nav.getByRole("link", { name: "Dashboard" })).toHaveAttribute("aria-current", "page");
    await expect(page.locator("header").getByText("Admin", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "View site" })).toBeVisible();
    await expect(page.getByRole("combobox", { name: /Search/ })).toBeVisible();
    for (const g of ["Auctions", "People", "Money", "Support", "Settings"]) await expect(nav.getByText(g, { exact: true })).toBeVisible();

    for (const { item, href, heading } of INVENTORY) {
      const link = nav.getByRole("link", { name: new RegExp(`^${item}`) }).first();
      await expect(link, item).toHaveAttribute("href", href);
      await link.click();
      await expect(page.getByRole("heading", { level: 1 }).first(), item).toBeVisible();
      await expect(page.getByRole("heading", { level: 1 }).first(), item).toHaveText(heading);
      await expect(nav.locator("[aria-current=page]"), item).toHaveCount(1);
      await expect(nav.getByRole("link", { name: new RegExp(`^${item}`) }).first(), item).toHaveAttribute("aria-current", "page");
    }
  });

  test("badges are only on action items and match the data; the dashboard lists them", async ({ page, context, seed }) => {
    const db = service();
    await createAuction({ seller: await createUser({ role: "seller" }), status: "draft" });
    await signIn(context, seed.admin);
    await page.goto("/admin");
    const nav = page.getByRole("navigation", { name: "Admin" });

    const draft = (await db.from("auctions").select("id", { count: "exact", head: true }).eq("status", "draft")).count ?? 0;
    const openReports = (await db.from("listing_reports").select("id", { count: "exact", head: true }).eq("status", "open")).count ?? 0;
    const cancellations = (await db.from("cancellation_cases").select("id", { count: "exact", head: true }).eq("status", "draft")).count ?? 0;
    expect(draft).toBeGreaterThan(0);
    await expect(nav.locator('[data-badge="review"]')).toContainText(String(draft));
    if (openReports) await expect(nav.locator('[data-badge="listing-reports"]')).toContainText(String(openReports));
    else await expect(nav.locator('[data-badge="listing-reports"]')).toHaveCount(0);
    if (cancellations) await expect(nav.locator('[data-badge="cancellations"]')).toContainText(String(cancellations));
    else await expect(nav.locator('[data-badge="cancellations"]')).toHaveCount(0);

    // Informational items never carry a badge.
    for (const key of ["live", "scheduled", "finished", "payments", "users", "conversations", "reports", "legal", "activity", "dashboard"]) {
      await expect(nav.locator(`[data-badge="${key}"]`)).toHaveCount(0);
    }
    const allowed = new Set(["review", "checks", "listing-reports", "business", "support", "cancellations"]);
    for (const el of await nav.locator("[data-badge]").all()) expect(allowed.has((await el.getAttribute("data-badge"))!)).toBe(true);
    expect(ACTION_BADGES.length).toBe(6);

    // The dashboard row for listings waiting for review, with its button.
    const row = page.locator('[data-attention="review"]');
    await expect(row).toContainText(`${draft} ${draft === 1 ? "listing" : "listings"} waiting for review`);
    await row.getByRole("link", { name: /^Review/ }).click();
    await expect(page).toHaveURL(/\/admin\/auctions\?tab=review$/);
  });

  test("the dashboard: glance numbers, AI usage and recent activity", async ({ page, context, seed }) => {
    await signIn(context, seed.admin);
    await page.goto("/admin");
    for (const h of ["Needs your attention", "Today at a glance", "AI usage this month", "Recent activity"]) {
      await expect(page.getByRole("heading", { level: 2, name: h })).toBeVisible();
    }
    await expect(page.locator("[data-assistant-stats]")).toContainText("Support assistant");
    await expect(page.locator("[data-check-stats]")).toContainText("Fake-listing checks, last 30 days");
    const db = service();
    const live = (await db.from("auctions").select("id", { count: "exact", head: true }).eq("status", "live")).count ?? 0;
    await expect(page.locator('[data-glance="glance-live"]')).toHaveText(String(live));
    await expectAccessible(page, "Admin dashboard");
  });

  test("old admin URLs still work", async ({ page, context, seed }) => {
    await signIn(context, seed.admin);
    for (const [old, now, h] of [
      ["/admin?tab=live", /\/admin\/auctions\?tab=live$/, /^Live/],
      ["/admin?tab=checks", /\/admin\/auctions\?tab=checks$/, /^Needs a check/],
      ["/admin?tab=closed", /\/admin\/auctions\?tab=closed$/, /^Rejected or withdrawn/],
      ["/admin?tab=live&requests=1", /\/admin\/auctions\?tab=live&requests=1$/, /^Live/],
    ] as const) {
      await page.goto(old);
      await expect(page, old).toHaveURL(now);
      await expect(page.getByRole("heading", { level: 1 }), old).toHaveText(h);
    }
  });

  test("search finds auctions by title and id, and members by username", async ({ page, context, seed }) => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, status: "draft" });
    const { data: row } = await service().from("auctions").select("title").eq("id", a.id).single<{ title: string }>();
    const { data: profile } = await service().from("profiles").select("username").eq("id", seller.id).single<{ username: string }>();
    await signIn(context, seed.admin);
    await page.goto("/admin");
    const box = page.getByRole("combobox", { name: /Search/ });
    await box.fill(row!.title.slice(0, 12));
    await expect(page.getByRole("option", { name: new RegExp(row!.title.slice(0, 12)) }).first()).toBeVisible();
    await box.fill(a.id);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/admin/auctions/${a.id}$`));
    await page.goto("/admin");
    await box.fill(profile!.username);
    await expect(page.getByRole("option", { name: new RegExp(profile!.username) }).first()).toBeVisible();
  });

  test("non-admins get 404 from every admin page and from the search", async ({ browser }) => {
    const context = await browser.newContext();
    await signIn(context, await createUser());
    const page = await context.newPage();
    for (const path of ["/admin", "/admin/auctions", "/admin/usage", "/admin/activity", "/admin/demo-data"]) {
      expect((await page.goto(path))?.status(), path).toBe(404);
    }
    expect((await context.request.get(`${APP_URL}/api/admin/search?q=bmw`)).status()).toBe(404);
    expect((await context.request.get(`${APP_URL}/api/admin/counts`)).status()).toBe(404);
    await context.close();
  });
});

test.describe("admin layout, phone", () => {
  test.skip(({ isMobile }) => !isMobile, "phone only");

  test("the sidebar is a drawer: opens from the top bar, keeps focus inside, Escape closes it", async ({ page, context, seed }) => {
    await signIn(context, seed.admin);
    await page.goto("/admin");
    await expect(page.getByRole("navigation", { name: "Admin" })).toHaveCount(0);
    const open = page.getByRole("button", { name: "Open admin menu" });
    await open.click();
    const drawer = page.getByRole("dialog");
    await expect(drawer.getByRole("navigation", { name: "Admin" })).toBeVisible();
    for (let i = 0; i < 30; i++) {
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => Boolean(document.activeElement?.closest("[role=dialog]")))).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(open).toBeFocused();
    await open.click();
    await drawer.getByRole("link", { name: /^Live/ }).click();
    await expect(page).toHaveURL(/\/admin\/auctions\?tab=live$/);
    await expect(drawer).toBeHidden();
    await expectAccessible(page, "Admin on a phone");
  });
});
