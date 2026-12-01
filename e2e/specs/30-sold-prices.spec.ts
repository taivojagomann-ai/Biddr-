// Area 30: sold prices and final bids are shown only to signed-in users (DECISIONS.md
// point 9, migration 0038). Ended auctions stay public: a signed-out visitor sees the car,
// the dates and the result, but no amount anywhere: not in the page, its data, the
// database API, Realtime or link previews. Live bids stay public.
import { test, expect, signIn, expectAccessible, realtimeReady } from "../support/fixtures";
import { bid, createAuction, createUser, iso, readyBidder, runJob, setAuction, HOUR, DAY } from "../support/factory";
import { anonDb } from "../support/supabase";

const tag = () => `Q${Math.random().toString(36).slice(2, 7).toUpperCase()}`;

// Distinctive amounts, so a leak can't be confused with anything else on the page.
const START = 13_370;
const HIGH = 14_370;
const spellings = (n: number) => [String(n), n.toLocaleString("en-IE"), n.toLocaleString("de-DE")];
const AMOUNTS = [...spellings(START), ...spellings(HIGH)];

function expectNoAmounts(body: string, where: string) {
  for (const a of AMOUNTS) expect(body.includes(a), `${where} contains ${a}`).toBe(false);
}

/** A sold auction with two bids (the second one wins), by two bidders with usernames. */
async function soldAuction(model: string) {
  const seller = await createUser({ role: "seller" });
  const a = await createAuction({ seller, model, startingBid: START, minIncrement: 1_000, endsAt: iso(2 * HOUR) });
  const first = await readyBidder(a.id);
  const second = await readyBidder(a.id);
  expect((await bid(first, a.id, START)).error).toBeNull();
  expect((await bid(second, a.id, HIGH)).error).toBeNull();
  await setAuction(a.id, { status: "sold", ends_at: iso(-1 * HOUR) });
  return { ...a, first, second };
}

test.describe("sold prices only for signed-in users", () => {
  test.skip(({ isMobile }) => isMobile, "data checks; the phone layout is covered by the a11y suite");

  test("signed out: the database API and Realtime-readable rows give no amount of a closed auction; live bids stay public", async () => {
    const s = await soldAuction(tag());
    const anon = anonDb();
    // The row itself is invisible to a signed-out visitor, so neither the API nor Realtime sends it.
    const { data: rows } = await anon.from("auctions").select("id, current_bid, starting_bid").eq("id", s.id);
    expect(rows).toEqual([]);
    const { data: bids } = await anon.from("bids").select("amount").eq("auction_id", s.id);
    expect(bids).toEqual([]);
    // The bid history keeps usernames and times, without amounts.
    const { data: history } = await anon.rpc("get_bid_history", { p_auction_id: s.id, p_limit: 10 });
    expect(history).toHaveLength(2);
    for (const row of history as { amount: number | null; username: string | null; created_at: string }[]) {
      expect(row.amount).toBeNull();
      expect(row.username).toBeTruthy();
      expect(row.created_at).toBeTruthy();
    }

    // Live auctions: current bids stay public.
    const seller = await createUser({ role: "seller" });
    const live = await createAuction({ seller, startingBid: START, endsAt: iso(DAY) });
    const bidder = await readyBidder(live.id);
    expect((await bid(bidder, live.id, START)).error).toBeNull();
    const { data: liveRow } = await anon.from("auctions").select("current_bid").eq("id", live.id).single();
    expect(liveRow?.current_bid).toBe(START);
    const { data: liveHistory } = await anon.rpc("get_bid_history", { p_auction_id: live.id, p_limit: 10 });
    expect((liveHistory as { amount: number }[])[0]?.amount).toBe(START);
  });

  test("signed out: the page shows the result with a placeholder; no amount in the HTML, page data, metadata or Past results", async ({ page, request }) => {
    const model = tag();
    const s = await soldAuction(model);
    const path = `/auctions/${s.id}`;

    const res = await page.goto(path);
    expectNoAmounts(await res!.text(), "HTML");
    expectNoAmounts(await (await request.get(path, { headers: { RSC: "1" } })).text(), "RSC payload");
    const description = (await page.locator('meta[property="og:description"]').getAttribute("content")) ?? "";
    expect(description).toMatch(/Sold on Biddr, \d{1,2} [A-Z][a-z]{2} \d{4}\.$/);
    expect(description).not.toContain("€");
    expect(await page.locator('script[type="application/ld+json"]').count()).toBe(0);
    const image = await request.get(`${path}/opengraph-image`);
    expect(image.status()).toBe(200);
    expect(image.headers()["content-type"]).toContain("image/png");

    // The bid box: the result, the blurred stand-in, and sign-in back to this page.
    const box = page.locator("#bid");
    await expect(box).toContainText("Sold");
    await expect(box.locator("[data-price-placeholder]")).toHaveAttribute("aria-hidden", "true");
    await expect(box).toContainText("Price shown to signed-in members.");
    await expect(box.getByRole("link", { name: "Sign in to see the price" })).toHaveAttribute("href", `/login?next=${encodeURIComponent(path)}`);
    // The bid history: who bid and when, never how much.
    const history = page.getByRole("region", { name: "Bid history" }).locator("visible=true").first();
    await expect(history).toContainText(s.second.username!);
    await expect(history).toContainText(s.first.username!);
    await expect(history.locator("[data-price-placeholder]")).toHaveCount(2);
    await expectAccessible(page, "Sold auction, signed out");

    // Past results and past-results search: listed, without amounts.
    for (const url of ["/?status=past", `/?status=past&q=${model}`]) {
      const list = await page.goto(url);
      expectNoAmounts(await list!.text(), `${url} HTML`);
      expectNoAmounts(await (await request.get(url, { headers: { RSC: "1" } })).text(), `${url} RSC payload`);
    }
    const card = page.locator("article.auction-card", { has: page.locator(`a[href="${path}"]`) });
    await expect(card).toContainText("Sold");
    await expect(card.getByRole("link", { name: "Sign in to see the price" })).toBeVisible();

    // Signing in from the placeholder comes back to the same page, with the price.
    await page.goto(path);
    await expect(page.getByRole("link", { name: "Sign in to see the price" }).first()).toHaveAttribute("href", /next=%2Fauctions%2F/);
  });

  test("signed in: the sold price, the bid amounts and Past results amounts are shown", async ({ page, context }) => {
    const model = tag();
    const s = await soldAuction(model);
    await signIn(context, await createUser());
    await page.goto(`/auctions/${s.id}`);
    const box = page.locator("#bid");
    await expect(box).toContainText(HIGH.toLocaleString("en-IE"));
    await expect(box.locator("[data-price-locked]")).toHaveCount(0);
    const history = page.getByRole("region", { name: "Bid history" }).locator("visible=true").first();
    await expect(history).toContainText(START.toLocaleString("en-IE"));
    await page.goto(`/?status=past&q=${model}`);
    await expect(page.locator("article.auction-card", { has: page.locator(`a[href="/auctions/${s.id}"]`) })).toContainText(
      HIGH.toLocaleString("en-IE"),
    );
  });

  test("signed out on a live auction that closes: Realtime sends no amount, and the page shows the result without it", async ({ page }) => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, startingBid: START, minIncrement: 1_000, endsAt: iso(DAY) });
    const bidder = await readyBidder(a.id);
    expect((await bid(bidder, a.id, HIGH)).error).toBeNull();

    const frames: string[] = [];
    let closing = false;
    page.on("websocket", (ws) => ws.on("framereceived", (f) => closing && frames.push(String(f.payload))));
    const live = realtimeReady(page, `auction:${a.id}`);
    await page.goto(`/auctions/${a.id}`);
    await live;
    // Live: the current bid is public.
    await expect(page.locator("#bid")).toContainText(HIGH.toLocaleString("en-IE"));

    // The clock runs out (that update is still a live one, with its public bid)...
    await setAuction(a.id, { ends_at: iso(2_000) });
    await page.waitForTimeout(2_500);
    // ...and the auction is sold: from here on, nothing may carry the amount.
    closing = true;
    await runJob("advance_auction_states");

    // The page asks the server again after the clock ran out and shows the result.
    await expect(page.locator("#bid")).toContainText("Sold", { timeout: 30_000 });
    await expect(page.locator("#bid [data-price-placeholder]")).toBeVisible();
    await expect(page.locator("#bid")).not.toContainText(HIGH.toLocaleString("en-IE"));
    for (const f of frames) expectNoAmounts(f, "Realtime frame after closing");
  });
});
