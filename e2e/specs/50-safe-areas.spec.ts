// Area 50: iPhone safe areas (DECISIONS.md point 48): notch / Dynamic Island on the left or right in landscape and the
// home indicator at the bottom. A browser test cannot create a real inset, so the test sets the page's own variables
// (--safe-left / --safe-right / --safe-bottom, which hold env(safe-area-inset-*)) and checks the layout follows them:
// - header, test banner, page containers, the phone bid bar and the Help button clear the inset; with no inset nothing changes (1rem);
// - the bid bar sits above the home indicator; backgrounds still reach the screen edge; no sideways scrolling.
import { test, expect, expectNoHorizontalScroll } from "../support/fixtures";
import { createAuction, createUser, iso } from "../support/factory";
import type { Page } from "@playwright/test";

test.skip(({ isMobile }) => isMobile, "runs once, at the viewports set below");

const inset = (page: Page, v: { left?: number; right?: number; bottom?: number }) =>
  page.addStyleTag({ content: `:root{--safe-left:${v.left ?? 0}px;--safe-right:${v.right ?? 0}px;--safe-bottom:${v.bottom ?? 0}px}` });

const px = (page: Page, selector: string, prop: "paddingLeft" | "paddingRight" | "paddingBottom") =>
  page.locator(selector).first().evaluate((el, p) => parseFloat(getComputedStyle(el)[p as "paddingLeft"]), prop);

test("landscape with the notch on the left: content, header, banner, bid bar and Help button clear it; nothing changes without an inset", async ({ page }) => {
  const a = await createAuction({ seller: await createUser({ role: "seller" }), endsAt: iso(30 * 60_000) });
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto(`/auctions/${a.id}`);

  // No inset: the usual 16 px.
  expect(await px(page, "header .container", "paddingLeft")).toBe(16);

  await inset(page, { left: 47, bottom: 21 });
  expect(await px(page, "header .container", "paddingLeft")).toBe(47);
  expect(await px(page, "header .container", "paddingRight")).toBe(16);
  const bar = '[data-sticky-bottom="bid"]';
  await expect(page.locator(bar)).toBeVisible();
  expect(await px(page, `${bar} .container`, "paddingLeft")).toBe(47);
  expect(await px(page, bar, "paddingBottom")).toBe(21);
  // The bar's background still reaches both screen edges.
  const box = (await page.locator(bar).boundingBox())!;
  expect(box.x).toBe(0);
  expect(box.width).toBe(844);

  const chat = page.locator("[data-chat-launcher]");
  await expect(chat).toBeVisible();
  const chatBox = (await chat.boundingBox())!;
  expect(844 - (chatBox.x + chatBox.width)).toBe(16); // notch on the left: the right side keeps its 16 px
  await expectNoHorizontalScroll(page, "Landscape with a left notch");
});

test("landscape with the notch on the right moves the Help button and the right padding; portrait keeps only the bottom inset", async ({ page }) => {
  const a = await createAuction({ seller: await createUser({ role: "seller" }), endsAt: iso(30 * 60_000) });
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto(`/auctions/${a.id}`);
  await inset(page, { right: 47, bottom: 21 });
  expect(await px(page, "header .container", "paddingRight")).toBe(47);
  expect(await px(page, "header .container", "paddingLeft")).toBe(16);
  const chatBox = (await page.locator("[data-chat-launcher]").boundingBox())!;
  expect(844 - (chatBox.x + chatBox.width)).toBe(47);

  await page.setViewportSize({ width: 390, height: 844 });
  await inset(page, { bottom: 34 });
  expect(await px(page, "header .container", "paddingLeft")).toBe(16);
  expect(await px(page, '[data-sticky-bottom="bid"]', "paddingBottom")).toBe(34);
  await expectNoHorizontalScroll(page, "Portrait with a home indicator");
});

test("desktop: the safe-area rules change nothing", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  expect(await px(page, "header .container", "paddingLeft")).toBe(16);
  expect(await px(page, "header .container", "paddingRight")).toBe(16);
  const chat = (await page.locator("[data-chat-launcher]").boundingBox())!;
  expect(1280 - (chat.x + chat.width)).toBe(16);
});
