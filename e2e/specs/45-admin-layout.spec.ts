// Area 45: the admin area's shared layout (DECISIONS.md points 32 and 53): top bar, a sidebar of main sections, the
// section's sub-pages as links at the top of the page, dashboard.
// - Sidebar: Dashboard, Auctions, People, Money, Support, a divider, Settings; the current section is marked; a section's
//   badge is the sum of its tabs' action badges.
// - Top of the page: the section's name is the h1; its tabs are links in a nav named after the section, the current one has
//   aria-current="page"; every admin page is reachable from them. Opening a section opens its first tab.
// - Badges show only action items and match the data; the dashboard lists what needs attention.
// - Under 1024 px the sidebar is a drawer, the tabs scroll sideways. Old /admin?tab=... links still work. Non-admins get 404.
import { test, expect, signIn, expectAccessible, expectNoHorizontalScroll } from "../support/fixtures";
import { APP_URL } from "../support/env";
import { createAuction, createUser, service } from "../support/factory";

const SECTIONS: { section: string; tabs: { item: string; href: string; heading: RegExp }[] }[] = [
  {
    section: "Auctions",
    tabs: [
      { item: "To review", href: "/admin/auctions?tab=review", heading: /^To review/ },
      { item: "Needs a check", href: "/admin/auctions?tab=checks", heading: /^Needs a check/ },
      { item: "Scheduled", href: "/admin/auctions?tab=scheduled", heading: /^Scheduled/ },
      { item: "Live", href: "/admin/auctions?tab=live", heading: /^Live/ },
      { item: "Finished", href: "/admin/auctions?tab=finished", heading: /^Finished/ },
      { item: "Rejected or withdrawn", href: "/admin/auctions?tab=closed", heading: /^Rejected or withdrawn/ },
      { item: "Listing reports", href: "/admin/listing-reports", heading: /Listing reports|reports/i },
      { item: "Premium seats", href: "/admin/premium-seats", heading: /Premium seats/i },
    ],
  },
  {
    section: "People",
    tabs: [
      { item: "Users", href: "/admin/users", heading: /^Users/ },
      { item: "Business profiles", href: "/admin/users#business", heading: /^Users/ },
    ],
  },
  {
    section: "Money",
    tabs: [
      { item: "Payments", href: "/admin/payments", heading: /Payments/i },
      { item: "Invoices", href: "/admin/invoices", heading: /Invoices/i },
      { item: "Finance", href: "/admin/finance", heading: /Finance/i },
      { item: "Cancellations", href: "/admin/cancellations", heading: /Cancellations/i },
    ],
  },
  {
    section: "Support",
    tabs: [
      { item: "Support chats", href: "/admin/messages?tab=support", heading: /./ },
      { item: "Reported conversations", href: "/admin/messages", heading: /./ },
      { item: "Reports", href: "/admin/reports", heading: /Reports/i },
    ],
  },
  {
    section: "Settings",
    tabs: [
      { item: "Legal texts", href: "/admin/legal", heading: /Legal/i },
      { item: "Usage and costs", href: "/admin/usage", heading: /^Usage and costs/ },
      { item: "Demo data", href: "/admin/demo-data", heading: /^Demo data/ },
      { item: "Activity log", href: "/admin/activity", heading: /^Activity log/ },
    ],
  },
];

const ACTION_BADGES = ["review", "checks", "listingReports", "business", "support", "cancellations"] as const;

test.describe("admin layout, desktop", () => {
  test.skip(({ isMobile }) => isMobile, "the sidebar is shown from 1024px; the drawer is tested on phones");

  test("every admin page is reachable from the sidebar's sections and their tabs, and the current ones are marked", async ({ page, context, seed }) => {
    await signIn(context, seed.admin);
    await page.goto("/admin");
    await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
    const nav = page.getByRole("navigation", { name: "Admin" });
    await expect(nav.getByRole("link", { name: "Dashboard" })).toHaveAttribute("aria-current", "page");
    await expect(page.locator("header").getByText("Admin", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "View site" })).toBeVisible();
    await expect(page.getByRole("combobox", { name: /Search/ })).toBeVisible();
    // The sidebar: the sections in order, a divider before Settings; the dashboard has no tabs.
    await expect(nav.locator("a[data-section]")).toHaveText([/^Dashboard/, /^Auctions/, /^People/, /^Money/, /^Support/, /^Settings/]);
    await expect(nav.locator("li[aria-hidden=true]")).toHaveCount(1);
    for (const section of ["Auctions", "People", "Money", "Support", "Settings"]) await expect(page.getByRole("navigation", { name: section })).toHaveCount(0);

    for (const { section, tabs } of SECTIONS) {
      // Opening a section opens its first tab.
      await nav.getByRole("link", { name: new RegExp(`^${section}`) }).click();
      await expect(page, section).toHaveURL(new RegExp(`${tabs[0]!.href.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}$`));
      const bar = page.getByRole("navigation", { name: section });
      await expect(page.getByRole("heading", { level: 1 }), section).toHaveText(section);
      await expect(page.getByRole("heading", { level: 1 }), section).toHaveCount(1);
      await expect(nav.locator("[aria-current]"), section).toHaveCount(1);
      await expect(nav.getByRole("link", { name: new RegExp(`^${section}`) }), section).toHaveAttribute("aria-current", "true");
      await expect(bar.getByRole("link")).toHaveCount(tabs.length);
      for (const { item, href, heading } of tabs) {
        const link = bar.getByRole("link", { name: new RegExp(`^${item}`) });
        await expect(link, item).toHaveAttribute("href", href);
        await link.click();
        await expect(page.getByRole("heading", { level: 1 }), item).toHaveText(section);
        await expect(page.getByRole("heading", { level: 2 }).first(), item).toHaveText(heading);
        await expect(bar.locator("[aria-current=page]"), item).toHaveCount(1);
        await expect(bar.getByRole("link", { name: new RegExp(`^${item}`) }), item).toHaveAttribute("aria-current", "page");
        await expect(nav.getByRole("link", { name: new RegExp(`^${section}`) }), item).toHaveAttribute("aria-current", "true");
      }
    }
  });

  test("the tabs are 44 px tall at least, the active one is bold with an orange underline, and the section keeps its place on one auction's page", async ({ page, context, seed }) => {
    const a = await createAuction({ seller: await createUser({ role: "seller" }), status: "draft" });
    await signIn(context, seed.admin);
    await page.goto("/admin/auctions?tab=live");
    const bar = page.getByRole("navigation", { name: "Auctions" });
    for (const link of await bar.getByRole("link").all()) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const active = bar.locator("[aria-current=page]");
    await expect(active).toHaveCSS("font-weight", "700");
    await expect(active).toHaveCSS("border-bottom-width", "2px");
    await expect(bar.getByRole("link", { name: /^Scheduled/ })).toHaveCSS("border-bottom-color", "rgba(0, 0, 0, 0)");
    // One auction's page: the sidebar still shows Auctions, the tabs are there with none marked, and the page keeps its own h1.
    await page.goto(`/admin/auctions/${a.id}`);
    await expect(page.getByRole("navigation", { name: "Admin" }).getByRole("link", { name: /^Auctions/ })).toHaveAttribute("aria-current", "true");
    await expect(bar.getByRole("link")).toHaveCount(8);
    await expect(bar.locator("[aria-current]")).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expectAccessible(page, "Admin auction page with tabs");
  });

  test("badges are only on action items and match the data; a section's badge is the sum of its tabs'; the dashboard lists them", async ({ page, context, seed }) => {
    const db = service();
    await createAuction({ seller: await createUser({ role: "seller" }), status: "draft" });
    await signIn(context, seed.admin);
    await page.goto("/admin");
    const nav = page.getByRole("navigation", { name: "Admin" });

    const count = async (table: string, col: string, value: string) => (await db.from(table).select("*", { count: "exact", head: true }).eq(col, value)).count ?? 0;
    const draft = await count("auctions", "status", "draft");
    const openReports = await count("listing_reports", "status", "open");
    const cancellations = await count("cancellation_cases", "status", "draft");
    const business = await count("business_profiles", "status", "not_checked");
    const support = await count("support_threads", "status", "open");
    const { count: checks } = await db.from("listing_verifications").select("auction_id, auction:auctions!inner(status)", { count: "exact", head: true }).eq("needs_admin", true).eq("auction.status", "draft");
    expect(draft).toBeGreaterThan(0);

    // A section's badge: its tabs' action counts added up; none when that is 0.
    const sums = { auctions: draft + (checks ?? 0) + openReports, people: business, money: cancellations, support, settings: 0, dashboard: 0 };
    for (const [section, n] of Object.entries(sums)) {
      const badge = nav.locator(`[data-badge="section-${section}"]`);
      if (n) await expect(badge, section).toContainText(String(n));
      else await expect(badge, section).toHaveCount(0);
    }

    // The tabs carry their own badges.
    await page.goto("/admin/auctions?tab=review");
    const bar = page.getByRole("navigation", { name: "Auctions" });
    await expect(bar.locator('[data-badge="review"]')).toContainText(String(draft));
    if (openReports) await expect(bar.locator('[data-badge="listing-reports"]')).toContainText(String(openReports));
    else await expect(bar.locator('[data-badge="listing-reports"]')).toHaveCount(0);
    await page.goto("/admin/cancellations");
    const money = page.getByRole("navigation", { name: "Money" });
    if (cancellations) await expect(money.locator('[data-badge="cancellations"]')).toContainText(String(cancellations));
    else await expect(money.locator('[data-badge="cancellations"]')).toHaveCount(0);

    // Informational tabs never carry a badge.
    for (const [path, section, keys] of [
      ["/admin/auctions?tab=live", "Auctions", ["live", "scheduled", "finished", "closed", "premium-seats"]],
      ["/admin/payments", "Money", ["payments", "invoices", "finance"]],
      ["/admin/users", "People", ["users"]],
      ["/admin/messages", "Support", ["conversations", "reports"]],
      ["/admin/legal", "Settings", ["legal", "usage", "demo", "activity"]],
    ] as const) {
      await page.goto(path);
      for (const key of keys) await expect(page.getByRole("navigation", { name: section }).locator(`[data-badge="${key}"]`), `${section}/${key}`).toHaveCount(0);
    }
    await page.goto("/admin");
    const allowed = new Set(["section-auctions", "section-people", "section-money", "section-support"]);
    for (const el of await nav.locator("[data-badge]").all()) expect(allowed.has((await el.getAttribute("data-badge"))!)).toBe(true);
    expect(ACTION_BADGES.length).toBe(6);

    // The dashboard row for listings waiting for review, with its button.
    const row = page.locator('[data-attention="review"]');
    await expect(row).toContainText(`${draft} ${draft === 1 ? "listing" : "listings"} waiting for review`);
    await row.getByRole("link", { name: /^Review/ }).click();
    await expect(page).toHaveURL(/\/admin\/auctions\?tab=review$/);
  });

  test("list pages have no back links and look alike: tab heading, one line, then the content", async ({ page, context, seed }) => {
    await signIn(context, seed.admin);
    const lists = [
      "/admin/auctions?tab=review", "/admin/auctions?tab=live", "/admin/listing-reports", "/admin/premium-seats", "/admin/users",
      "/admin/payments", "/admin/invoices", "/admin/finance", "/admin/cancellations", "/admin/messages?tab=support", "/admin/messages",
      "/admin/reports", "/admin/legal", "/admin/usage", "/admin/demo-data", "/admin/activity",
    ];
    for (const path of lists) {
      await page.goto(path);
      const content = page.locator("#admin-content");
      // No leftover back links ("← All auctions", "Back to admin", "← Admin"); the tabs are the way around.
      await expect(content.getByRole("link", { name: /All auctions|Back to|←/ }), path).toHaveCount(0);
      await expect(content.locator("main").getByRole("link", { name: "Admin", exact: true }), path).toHaveCount(0);
      // One h1 (the section), then the tab's own h2 straight after the tab bar, and a one-line description right under it.
      await expect(page.getByRole("heading", { level: 1 }), path).toHaveCount(1);
      const h2 = content.locator("main h2").first();
      await expect(h2, path).toBeVisible();
      expect(await h2.evaluate((el) => (el.nextElementSibling as HTMLElement | null)?.tagName), path).toBe("P");
      // Same spacing as Auctions → To review: the heading starts 32 px (phone) or 40 px (desktop) under the tab bar.
      const gap = await page.evaluate(() => {
        const bar = document.querySelector("#admin-content nav")!.closest("div.border-b")!.getBoundingClientRect().bottom;
        const h = document.querySelector("#admin-content main h2")!.getBoundingClientRect().top;
        return Math.round(h - bar);
      });
      expect([32, 40], path).toContain(gap);
    }
  });

  test("detail pages have one back link, to the tab the item belongs to, keeping the list's filters", async ({ page, context, seed }) => {
    const seller = await createUser({ role: "seller" });
    const draft = await createAuction({ seller, status: "draft" });
    const live = await createAuction({ seller, status: "live" });
    await signIn(context, seed.admin);
    const back = page.locator("#admin-content main > a").first();
    // Straight to the page: the auction's own status tab.
    await page.goto(`/admin/auctions/${draft.id}`);
    await expect(back).toHaveText("To review");
    await expect(back).toHaveAttribute("href", "/admin/auctions?tab=review");
    await page.goto(`/admin/auctions/${live.id}`);
    await expect(back).toHaveText("Live");
    await expect(back).toHaveAttribute("href", "/admin/auctions?tab=live");
    expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expect(back.locator("svg")).toBeVisible();
    // Opened from a list: back to that list as it was.
    await page.goto("/admin/auctions?tab=live");
    await page.locator(`a[href="/admin/auctions/${live.id}"]`).first().click();
    await expect(page).toHaveURL(new RegExp(`/admin/auctions/${live.id}$`));
    await expect(back).toHaveAttribute("href", "/admin/auctions?tab=live");
    await back.click();
    await expect(page).toHaveURL(/\/admin\/auctions\?tab=live$/);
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
    // Like the dashboard: a live auction past its end time is over, even before the job closes it (other specs leave some).
    const live = (await db.from("auctions").select("id", { count: "exact", head: true }).eq("status", "live").or(`ends_at.gt.${new Date().toISOString()},paused_at.not.is.null`)).count ?? 0;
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
      await expect(page.getByRole("heading", { level: 2 }).first(), old).toHaveText(h);
      await expect(page.getByRole("navigation", { name: "Auctions" }).locator("[aria-current=page]"), old).toHaveText(h);
      await expect(page.getByRole("navigation", { name: "Admin" }).getByRole("link", { name: /^Auctions/ }), old).toHaveAttribute("aria-current", "true");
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
    await drawer.getByRole("link", { name: /^Auctions/ }).click();
    await expect(page).toHaveURL(/\/admin\/auctions\?tab=review$/);
    await expect(drawer).toBeHidden();
    await expectAccessible(page, "Admin on a phone");
  });

  test("the tabs stay on the page as a bar that scrolls sideways; the page itself doesn't", async ({ page, context, seed }) => {
    await signIn(context, seed.admin);
    await page.goto("/admin/auctions?tab=live");
    const bar = page.getByRole("navigation", { name: "Auctions" });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Auctions");
    await expect(bar.getByRole("link", { name: /^Live/ })).toHaveAttribute("aria-current", "page");
    // Eight tabs don't fit a phone: the bar scrolls, the page doesn't.
    expect(await bar.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await expectNoHorizontalScroll(page, "Admin tabs on a phone");
    // The last tab can be reached and opened.
    const last = bar.getByRole("link", { name: /^Premium seats/ });
    await last.scrollIntoViewIfNeeded();
    await last.click();
    await expect(page).toHaveURL(/\/admin\/premium-seats$/);
    await expect(page.getByRole("navigation", { name: "Auctions" }).getByRole("link", { name: /^Premium seats/ })).toHaveAttribute("aria-current", "page");
    await expectNoHorizontalScroll(page, "Premium seats on a phone");
  });
});
