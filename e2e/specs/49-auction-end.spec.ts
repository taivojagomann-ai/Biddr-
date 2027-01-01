// Area 49: the end of an auction (DECISIONS.md point 45): the page treats an auction as over from its end time, even before
// the database has closed it (it does so once a minute); the last-minute ring; the result states only after the server settles.
// - an auction past its end time is not in the live lists, and its page says "Bidding closed" (never "Closing…"), with no bid button;
// - the ring appears in the last minute, turns red in the last 10 seconds, and the panel closes at 0:00 without a reload;
// - a late bid (anti-sniping, +2 minutes) takes the panel back to normal;
// - "You won!" (and the confetti, once) only after the server has settled the auction, never because the timer reached 0;
// - everyone else sees the result and "See similar cars"; the phone bar has the same states; the formats and phases are exact.
import { test, expect, expectAccessible, expectNoHorizontalScroll, realtimeReady, signIn } from "../support/fixtures";
import { bid, createAuction, createUser, getAuction, iso, readyBidder, runJob, setAuction } from "../support/factory";
import { endView, endViewPreview, formatPanelTime, isPastEnd, panelPhase, timerAnnouncement } from "../../lib/auction-end";
import { clearConfettiMemory, confettiKey } from "../../components/auction/win-confetti";

test.skip(({ isMobile }) => isMobile, "runs once; the phone bar is checked at a phone width below");

const errorCode = (e: { message?: string } | null) => e?.message ?? null;
/** Keeps an auction "live but past its end time": the page's own call to the settle route (DECISIONS.md point 46) is answered "not settled". */
async function holdSettle(page: import("@playwright/test").Page) {
  await page.route("**/api/auctions/*/settle", (route) => route.fulfill({ status: 200, contentType: "application/json", body: '{"status":"live","settled":false}' }));
}
const SEC = 1000;
const MIN = 60 * SEC;

test.describe("the rules, without a browser", () => {
  test("the time left reads 1d 4h, 5h 12m, 42m and 4:37", () => {
    expect(formatPanelTime(26 * 3600 * SEC + 59 * MIN)).toBe("1d 2h");
    expect(formatPanelTime(5 * 3600 * SEC + 12 * MIN + 30 * SEC)).toBe("5h 12m");
    expect(formatPanelTime(42 * MIN + 5 * SEC)).toBe("42m");
    expect(formatPanelTime(10 * MIN)).toBe("10m");
    expect(formatPanelTime(4 * MIN + 37 * SEC)).toBe("4:37");
    expect(formatPanelTime(59 * SEC + 200)).toBe("1:00");
    expect(formatPanelTime(0)).toBe("0:00");
  });

  test("phases: normal over 60 s, ring to 10 s, red below, closed at 0", () => {
    expect(panelPhase(61 * SEC)).toBe("normal");
    expect(panelPhase(60 * SEC)).toBe("ring");
    expect(panelPhase(11 * SEC)).toBe("ring");
    expect(panelPhase(10 * SEC)).toBe("red");
    expect(panelPhase(1)).toBe("red");
    expect(panelPhase(0)).toBe("closed");
    // A late bid that takes the end to 2:00 brings the panel back to normal; the ring returns at 1:00.
    expect(panelPhase(2 * MIN)).toBe("normal");
  });

  test("past the end time an auction is over before the database says so; a paused one is not", () => {
    const now = Date.now();
    expect(isPastEnd({ status: "live", ends_at: new Date(now - 1).toISOString() }, now)).toBe(true);
    expect(isPastEnd({ status: "live", ends_at: new Date(now + 1000).toISOString() }, now)).toBe(false);
    expect(isPastEnd({ status: "live", ends_at: new Date(now - 1).toISOString(), paused_at: new Date(now - 5000).toISOString() }, now)).toBe(false);
    expect(isPastEnd({ status: "sold", ends_at: new Date(now - 1).toISOString() }, now)).toBe(false);
  });

  test("the confetti is remembered per settlement (auction id + end time), not per auction id", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const first = "2026-05-01T10:00:00+00:00";
    // The same instant in the other spelling (realtime vs server render) is the same settlement.
    expect(confettiKey(id, first, "u")).toBe(confettiKey(id, "2026-05-01T10:00:00.000Z", "u"));
    // A reset or relisted auction closes at a new time: a new settlement, so it celebrates again.
    expect(confettiKey(id, "2026-05-01T12:30:00+00:00", "u")).not.toBe(confettiKey(id, first, "u"));
    // Another winner of the same settlement, and another auction, are separate too.
    expect(confettiKey(id, first, "v")).not.toBe(confettiKey(id, first, "u"));
    expect(confettiKey("22222222-2222-4222-8222-222222222222", first, "u")).not.toBe(confettiKey(id, first, "u"));
    // The old per-auction key never matches a new one.
    expect(confettiKey(id, first, "u")).not.toBe(`biddr:won:${id}:u`);
    expect(confettiKey(id, null, "u")).toBe(`biddr:won:${id}:none:u`);
  });

  test("clearConfettiMemory forgets every remembered win of that auction only", () => {
    const store = new Map<string, string>();
    const fake = {
      get length() { return store.size; },
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      removeItem: (k: string) => void store.delete(k),
    };
    const g = globalThis as unknown as { window?: unknown };
    const before = g.window;
    g.window = { localStorage: fake };
    try {
      const a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      const b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
      store.set(confettiKey(a, "2026-05-01T10:00:00Z", "u"), "1");
      store.set(confettiKey(a, "2026-05-02T10:00:00Z", "u"), "1");
      store.set(`biddr:won:${a}:u`, "1"); // the old per-auction key
      store.set(confettiKey(b, "2026-05-01T10:00:00Z", "u"), "1");
      store.set("biddr:sell-draft:u", "keep");
      expect(clearConfettiMemory(a)).toBe(3);
      expect(Array.from(store.keys()).sort()).toEqual([confettiKey(b, "2026-05-01T10:00:00Z", "u"), "biddr:sell-draft:u"].sort());
    } finally {
      g.window = before;
    }
  });

  test("the win state needs the server's settlement: a timer at 0 only gives Bidding closed", () => {
    const base = { is_demo: false, paused_at: null, ends_at: new Date().toISOString(), leading_bidder_id: "me", sold_via: null, price_hidden: false } as const;
    expect(endView({ ...base, status: "live" }, "me", false, 0).kind).toBe("closed");
    expect(endView({ ...base, status: "live" }, "me", false, 30 * SEC).kind).toBe("ring");
    expect(endView({ ...base, status: "live" }, "me", false, 5 * MIN).kind).toBe("running");
    expect(endView({ ...base, status: "sold" }, "me", false, 0).kind).toBe("won");
    expect(endView({ ...base, status: "sold" }, "someone-else", false, 0)).toEqual({ kind: "result", label: "Sold" });
    expect(endView({ ...base, status: "sold", sold_via: "post_auction" }, "me", false, 0).kind).toBe("result");
    expect(endView({ ...base, status: "reserve_not_met" }, "me", false, 0)).toEqual({ kind: "result", label: "Reserve not met" });
    expect(endView({ ...base, status: "ended" }, "me", false, 0)).toEqual({ kind: "result", label: "Ended" });
    expect(endView({ ...base, status: "live" }, "me", true, 0).kind).toBe("running");
    // A demo auction counts down like a real one.
    expect(endView({ ...base, is_demo: true, status: "live" }, "me", false, 30 * SEC).kind).toBe("ring");
  });

  test("the preview switch (?endview=) works on test sites only", () => {
    expect(endViewPreview("ring", null, false)).toBe(45);
    expect(endViewPreview("ring", "30", false)).toBe(30);
    expect(endViewPreview("red", null, false)).toBe(7);
    expect(endViewPreview("red", "50", false)).toBe(10);
    expect(endViewPreview("closed", null, false)).toBe(0);
    expect(endViewPreview("ring", "abc", false)).toBe(45);
    expect(endViewPreview("nonsense", null, false)).toBeNull();
    expect(endViewPreview(null, null, false)).toBeNull();
    expect(endViewPreview("ring", null, true)).toBeNull(); // never on the live site
  });

  test("what is announced: 1 minute left, 10 seconds left, Bidding closed", () => {
    expect(timerAnnouncement(61 * SEC, 60 * SEC)).toBe("1 minute left");
    expect(timerAnnouncement(11 * SEC, 10 * SEC)).toBe("10 seconds left");
    expect(timerAnnouncement(1 * SEC, 0)).toBe("Bidding closed");
    expect(timerAnnouncement(30 * SEC, 29 * SEC)).toBeNull();
    expect(timerAnnouncement(null, 59 * SEC)).toBeNull();
  });
});

test.describe("an auction past its end time, before the database has closed it", () => {
  test("it is not in the live lists, and its page says Bidding closed with no bid button", async ({ page }) => {
    await holdSettle(page);
    const a = await createAuction({ seller: await createUser({ role: "seller" }), endsAt: iso(2 * MIN) });
    await page.goto("/");
    await expect(page.getByRole("link", { name: a.title })).toBeVisible();
    await setAuction(a.id, { ends_at: iso(-5 * SEC) }); // the status stays "live": the job has not run
    for (const url of ["/", "/?status=ending", "/?status=newest"]) {
      await page.goto(url);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.getByRole("link", { name: a.title }), url).toHaveCount(0);
    }
    await page.goto(`/auctions/${a.id}`);
    await expect(page.locator("#bid")).toHaveAttribute("data-end-view", "closed");
    await expect(page.locator("#bid").getByText("Bidding closed").first()).toBeVisible();
    await expect(page.getByRole("button", { name: /^(Bid €|Place bid)/ })).toHaveCount(0);
    for (const text of ["Closing…", "Finishing…"]) await expect(page.getByText(text)).toHaveCount(0);
    await expectAccessible(page, "A closed auction before settlement");
  });
});

test.describe("bids after the end time", () => {
  test("the database refuses a bid after ends_at even before the job has run, and so does the card hold route", async ({ page, context }) => {
    const a = await createAuction({ seller: await createUser({ role: "seller" }), startingBid: 10_000, endsAt: iso(30 * MIN) });
    const b = await readyBidder(a.id);
    await setAuction(a.id, { ends_at: iso(-3 * SEC) }); // status is still "live"
    expect(errorCode((await bid(b, a.id, 10_000)).error)).toBe("AUCTION_ENDED");
    await signIn(context, b);
    const res = await page.request.post("/api/stripe/hold", { data: { auctionId: a.id, bidAmount: 10_000 } });
    expect(res.status()).toBe(409);
    expect((await res.json()).error).toBe("Bidding has closed on this car.");
  });
});

test.describe("settling at the end time (DECISIONS.md point 46)", () => {
  test("the settle route closes a due auction at once, and does nothing for one that is running, paused or unknown", async ({ request }) => {
    const seller = await createUser({ role: "seller" });
    const due = await createAuction({ seller, startingBid: 10_000, endsAt: iso(30 * MIN) });
    const winner = await readyBidder(due.id);
    expect((await bid(winner, due.id, 10_000)).error).toBeNull();
    const running = await createAuction({ seller, endsAt: iso(30 * MIN) });
    const paused = await createAuction({ seller, endsAt: iso(30 * MIN) });
    await setAuction(due.id, { ends_at: iso(-2 * SEC) });
    await setAuction(paused.id, { ends_at: iso(-2 * SEC), paused_at: iso(-10 * SEC) });

    const ok = await request.post(`/api/auctions/${due.id}/settle`);
    expect(ok.status()).toBe(200);
    expect(await ok.json()).toEqual({ status: "sold", settled: true });
    expect((await getAuction<{ status: string }>(due.id)).status).toBe("sold");

    // Asking again changes nothing.
    expect(await (await request.post(`/api/auctions/${due.id}/settle`)).json()).toEqual({ status: "sold", settled: false });
    // Not yet over, or paused: nothing happens, whoever asks.
    expect(await (await request.post(`/api/auctions/${running.id}/settle`)).json()).toEqual({ status: "live", settled: false });
    expect(await (await request.post(`/api/auctions/${paused.id}/settle`)).json()).toEqual({ status: "live", settled: false });
    expect((await getAuction<{ status: string }>(paused.id)).status).toBe("live");
    expect((await request.post("/api/auctions/not-an-id/settle")).status()).toBe(400);
    expect((await request.post("/api/auctions/00000000-0000-4000-8000-000000000000/settle")).status()).toBe(404);
  });

  test("the page asks for the result at 0:00 and shows it without a reload and without the once-a-minute job", async ({ page, context }) => {
    const a = await createAuction({ seller: await createUser({ role: "seller" }), startingBid: 10_000, endsAt: iso(30 * MIN) });
    const winner = await readyBidder(a.id);
    expect((await bid(winner, a.id, 10_000)).error).toBeNull();
    await signIn(context, winner);
    await setAuction(a.id, { ends_at: iso(9 * SEC) });
    await page.goto(`/auctions/${a.id}`);
    await page.evaluate(() => ((window as unknown as { __noReload: boolean }).__noReload = true));
    await expect(page.locator("#bid")).toHaveAttribute("data-end-view", "won", { timeout: 25_000 });
    expect(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true);
  });
});

test.describe("the last minute", () => {
  test("the ring appears, turns red, and the panel closes at 0:00 without a reload", async ({ page }) => {
    await holdSettle(page);
    const a = await createAuction({ seller: await createUser({ role: "seller" }), endsAt: iso(22 * SEC) });
    await page.goto(`/auctions/${a.id}`);
    await page.evaluate(() => ((window as unknown as { __noReload: boolean }).__noReload = true));
    const panel = page.locator("#bid");
    await expect(panel).toHaveAttribute("data-end-view", "ring");
    await expect(panel.getByText("Ends in", { exact: true })).toBeVisible();
    await expect(panel.locator("[data-ring-tone]")).toHaveAttribute("data-ring-tone", "orange");
    await expect(panel.getByText("Final minute")).toHaveCount(0);
    await expect(panel.getByRole("button", { name: /^Bid €/ })).toBeVisible();
    await expectAccessible(page, "The ring countdown", "#bid");
    await expect(panel.locator("[data-ring-tone]")).toHaveAttribute("data-ring-tone", "red", { timeout: 20_000 });
    await expect(panel).toHaveAttribute("data-end-view", "closed", { timeout: 25_000 });
    await expect(panel.locator("[data-ring-tone]")).toHaveAttribute("data-ring-tone", "grey");
    await expect(panel.getByText("Bidding closed").first()).toBeVisible();
    await expect(page.getByRole("button", { name: /^(Bid €|Place bid)/ })).toHaveCount(0);
    await expect(page.locator("[data-timer-status]")).toHaveText("Bidding closed");
    expect(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true);
  });

  test("the ring shows for a panel with 30 s left, also on a demo listing", async ({ page }) => {
    const seller = await createUser({ role: "seller" });
    for (const isDemo of [false, true]) {
      const a = await createAuction({ seller, endsAt: iso(30 * SEC), isDemo });
      await page.goto(`/auctions/${a.id}`);
      const panel = page.locator("#bid");
      await expect(panel, isDemo ? "demo" : "real").toHaveAttribute("data-end-view", "ring");
      await expect(panel.getByText("Ends in", { exact: true })).toBeVisible();
      await expect(panel.locator("[data-ring-tone]")).toBeVisible();
      await expect(panel.getByText("Time left")).toHaveCount(0);
    }
  });

  test("?endview= shows the ring, the red ring and Bidding closed on a test site without waiting", async ({ page }) => {
    const a = await createAuction({ seller: await createUser({ role: "seller" }), endsAt: iso(2 * 24 * 60 * MIN) });
    await page.goto(`/auctions/${a.id}`);
    await expect(page.locator("#bid")).toHaveAttribute("data-end-view", "running");
    await page.goto(`/auctions/${a.id}?endview=ring&seconds=45`);
    await expect(page.locator("#bid")).toHaveAttribute("data-end-view", "ring");
    await expect(page.locator("#bid").locator("[data-ring-tone]")).toHaveAttribute("data-ring-tone", "orange");
    await page.goto(`/auctions/${a.id}?endview=red`);
    await expect(page.locator("#bid").locator("[data-ring-tone]")).toHaveAttribute("data-ring-tone", "red");
    await page.goto(`/auctions/${a.id}?endview=closed`);
    await expect(page.locator("#bid")).toHaveAttribute("data-end-view", "closed");
    await expect(page.getByRole("button", { name: /^Bid €/ })).toHaveCount(0);
  });

  test("a late bid that adds 2 minutes takes the panel back to normal", async ({ page }) => {
    const a = await createAuction({ seller: await createUser({ role: "seller" }), endsAt: iso(50 * SEC) });
    const b = await readyBidder(a.id);
    const ready = realtimeReady(page, `auction:${a.id}`);
    await page.goto(`/auctions/${a.id}`);
    await ready;
    const panel = page.locator("#bid");
    await expect(panel).toHaveAttribute("data-end-view", "ring");
    expect((await bid(b, a.id, 10_000)).error).toBeNull();
    await expect(panel).toHaveAttribute("data-end-view", "running", { timeout: 15_000 });
    await expect(panel.getByText("Time left")).toBeVisible();
    await expect(panel.getByText("Ends in", { exact: true })).toHaveCount(0);
    await expect(page.locator("[data-timer-status]")).toHaveText("Time extended to 2 minutes");
  });

  test("on a phone the bar has the ring with the seconds, then Bidding closed", async ({ page }) => {
    await holdSettle(page);
    await page.setViewportSize({ width: 390, height: 844 });
    const a = await createAuction({ seller: await createUser({ role: "seller" }), endsAt: iso(30 * SEC) });
    await page.goto(`/auctions/${a.id}`);
    const bar = page.locator('[data-sticky-bottom="bid"]');
    await expect(bar).toHaveAttribute("data-end-view", "ring");
    await expect(bar.getByText("Ends in", { exact: true })).toBeVisible();
    // The time is in the ring only (m:ss), never twice; next to it the current bid.
    await expect(bar.getByText(/^\d:\d\d$/)).toHaveCount(1);
    await expect(bar.getByText(/^Current bid$|^Starting bid$/)).toBeVisible();
    await expect(bar.getByRole("button", { name: "Place bid" })).toBeVisible();
    await expectNoHorizontalScroll(page, "The phone bar in the last minute");
    await expectAccessible(page, "The phone bar in the last minute", '[data-sticky-bottom="bid"]');
    await expect(bar).toHaveAttribute("data-end-view", "closed", { timeout: 35_000 });
    await expect(bar.getByText("Bidding closed")).toBeVisible();
    await expect(bar.getByRole("button")).toHaveCount(0);
  });
});

test.describe("the result, only after the server has settled it", () => {
  test("the winner sees You won! only after settlement, with the confetti once; everyone else sees the result", async ({ page, context, browser }) => {
    const a = await createAuction({ seller: await createUser({ role: "seller" }), startingBid: 10_000, endsAt: iso(30 * MIN) });
    const winner = await readyBidder(a.id);
    expect((await bid(winner, a.id, 10_000)).error).toBeNull();
    const stranger = await createUser({});

    await holdSettle(page);
    await signIn(context, winner);
    const ready = realtimeReady(page, `auction:${a.id}`);
    await page.goto(`/auctions/${a.id}`);
    await ready;
    // The end time passes but nothing has settled: closed, not won.
    await setAuction(a.id, { ends_at: iso(2 * SEC) });
    const panel = page.locator("#bid");
    await expect(panel).toHaveAttribute("data-end-view", "closed", { timeout: 15_000 });
    await expect(page.getByText("You won!")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Pay buyer fee to see seller" })).toHaveCount(0);
    // The server settles it.
    await runJob("advance_auction_states");
    const settled = await getAuction<{ ends_at: string }>(a.id);
    const winKey = confettiKey(a.id, settled.ends_at, winner.id);
    expect(await page.evaluate((k) => window.localStorage.getItem(k), winKey)).toBeNull();
    await expect(panel).toHaveAttribute("data-end-view", "won", { timeout: 20_000 });
    await expect(panel.getByText("You won!")).toBeVisible();
    await expect(panel.locator("[data-ring-tone]")).toHaveAttribute("data-ring-tone", "green");
    await expect(panel.getByText("Buyer fee", { exact: true })).toBeVisible();
    await expect(panel.getByRole("link", { name: "Pay buyer fee to see seller" })).toHaveAttribute("href", "/account/purchases");
    await expect(page.getByRole("status").filter({ hasText: "You won the auction" })).toHaveCount(1);
    await expect.poll(() => page.evaluate((k) => window.localStorage.getItem(k), winKey)).toBe("1");
    await expectAccessible(page, "The win state", "#bid");

    // A reload does not celebrate again: the canvas of the first burst is gone and none is made.
    await page.reload();
    await expect(page.locator("#bid")).toHaveAttribute("data-end-view", "won");
    await page.waitForTimeout(800);
    await expect(page.locator("canvas")).toHaveCount(0);

    // Everyone else: the result and "See similar cars", no confetti.
    const other = await browser.newContext();
    await signIn(other, stranger);
    const p2 = await other.newPage();
    await p2.goto(`/auctions/${a.id}`);
    await expect(p2.locator("#bid")).toHaveAttribute("data-end-view", "result");
    await expect(p2.locator("#bid").getByText("Sold", { exact: true }).first()).toBeVisible();
    await expect(p2.locator("#bid").locator("[data-ring-tone]")).toHaveAttribute("data-ring-tone", "grey");
    await expect(p2.locator("#bid").getByRole("link", { name: "See similar cars" })).toBeVisible();
    await expect(p2.getByText("You won!")).toHaveCount(0);
    await expect(p2.locator("canvas")).toHaveCount(0);
    await other.close();
  });

  test("with reduced motion there is no confetti and nothing is remembered", async ({ page, context }) => {
    const a = await createAuction({ seller: await createUser({ role: "seller" }), startingBid: 10_000, endsAt: iso(30 * MIN) });
    const winner = await readyBidder(a.id);
    expect((await bid(winner, a.id, 10_000)).error).toBeNull();
    await setAuction(a.id, { ends_at: iso(-SEC) });
    await runJob("advance_auction_states");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await signIn(context, winner);
    await page.goto(`/auctions/${a.id}`);
    await expect(page.locator("#bid")).toHaveAttribute("data-end-view", "won");
    await page.waitForTimeout(800);
    await expect(page.locator("canvas")).toHaveCount(0);
    const settled = await getAuction<{ ends_at: string }>(a.id);
    expect(await page.evaluate((k) => window.localStorage.getItem(k), confettiKey(a.id, settled.ends_at, winner.id))).toBeNull();
  });

  test("an earlier win of the same auction id does not silence the next one (reset or relisted auction)", async ({ page, context }) => {
    const a = await createAuction({ seller: await createUser({ role: "seller" }), startingBid: 10_000, endsAt: iso(30 * MIN) });
    const winner = await readyBidder(a.id);
    expect((await bid(winner, a.id, 10_000)).error).toBeNull();
    await setAuction(a.id, { ends_at: iso(-SEC) });
    await runJob("advance_auction_states");
    const settled = await getAuction<{ ends_at: string }>(a.id);
    const current = confettiKey(a.id, settled.ends_at, winner.id);
    await signIn(context, winner);
    // What an earlier test win left in this browser: the old per-auction key, and the key of another settlement (another end time).
    await page.addInitScript(([oldKey, otherSettlement]) => {
      window.localStorage.setItem(oldKey, "1");
      window.localStorage.setItem(otherSettlement, "1");
    }, [`biddr:won:${a.id}:${winner.id}`, confettiKey(a.id, "2020-01-01T00:00:00Z", winner.id)] as const);
    await page.goto(`/auctions/${a.id}`);
    await expect(page.locator("#bid")).toHaveAttribute("data-end-view", "won");
    // It fires now (this settlement has no memory yet) and remembers this settlement only.
    await expect.poll(() => page.evaluate((k) => window.localStorage.getItem(k), current)).toBe("1");
    await expect(page.locator("canvas")).toHaveCount(1, { timeout: 5_000 });
  });

  test("reserve not met and no bids show their result with See similar cars", async ({ page }) => {
    const seller = await createUser({ role: "seller" });
    const short = await createAuction({ seller, startingBid: 10_000, reserve: 50_000, endsAt: iso(30 * MIN) });
    const empty = await createAuction({ seller, endsAt: iso(30 * MIN) });
    expect((await bid(await readyBidder(short.id), short.id, 10_000)).error).toBeNull();
    for (const x of [short, empty]) await setAuction(x.id, { ends_at: iso(-SEC) });
    await runJob("advance_auction_states");
    await page.goto(`/auctions/${short.id}`);
    await expect(page.locator("#bid")).toHaveAttribute("data-end-view", "result");
    await expect(page.locator("#bid").getByText("Reserve not met").first()).toBeVisible();
    await page.goto(`/auctions/${empty.id}`);
    await expect(page.locator("#bid").getByText("Ended", { exact: true }).first()).toBeVisible();
    await expect(page.locator("#bid").getByRole("link", { name: "See similar cars" })).toBeVisible();
  });
});
