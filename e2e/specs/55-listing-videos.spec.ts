// Area 55: the listing videos (DECISIONS.md point 62): the cold start video and the optional repair video share the
// gallery's "Video" tab; "Watch cold start" under the main photo opens it; nothing is requested from the video provider
// until that video's own Play is pressed (youtube-nocookie.com for YouTube). Runs on the desktop and the phone project.
// - the link rules: the repair video takes the same YouTube/Vimeo links as the cold start video, stored normalised;
// - the tab, the button, the labels ("Cold start and walkaround", "Repair") and the privacy behaviour on the auction page;
// - a link that is not a YouTube or Vimeo video gives no tab and no button.
import { test, expect } from "../support/fixtures";
import { createAuction, createUser, service } from "../support/factory";
import { photosSchema } from "../../lib/sell";
import { listingSchema } from "../../lib/admin-schemas";
import { videoEmbed } from "../../lib/video-embed";

const COLD = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const REPAIR = "https://vimeo.com/123456789";

test.describe("the link rules, without a browser", () => {
  const photos = { exterior: [], interior: [], mechanical: [], before: [] };

  test("the sell form takes an optional repair video with the same check as the cold start video", () => {
    const ok = (v: Record<string, unknown>) => photosSchema(false).safeParse({ photos, ...v });
    // Photos are still required here, so read the issues and look only at the video fields.
    const paths = (r: ReturnType<typeof ok>) => (r.success ? [] : r.error.issues.map((i) => String(i.path[0]) + "." + String(i.path[1] ?? "")));
    expect(paths(ok({ videoUrl: "", repairVideoUrl: "" })).filter((p) => p.startsWith("videoUrl") || p.startsWith("repairVideoUrl"))).toEqual([]);
    expect(paths(ok({ videoUrl: "", repairVideoUrl: "https://youtu.be/9bZkp7q19f0" })).filter((p) => p.startsWith("repairVideoUrl"))).toEqual([]);
    // An older saved draft has no repairVideoUrl at all: still fine.
    expect(paths(ok({ videoUrl: "" })).filter((p) => p.startsWith("repairVideoUrl"))).toEqual([]);
    for (const bad of ["https://example.com/v", "not a link", "https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ"]) {
      expect(paths(ok({ videoUrl: "", repairVideoUrl: bad })), bad).toContain("repairVideoUrl.");
    }
  });

  test("a full listing with photos stores the normalised repair link, or null", () => {
    const full = { photos: { exterior: Array(6).fill("u"), interior: Array(4).fill("u"), mechanical: Array(2).fill("u"), before: [] }, videoUrl: COLD };
    const a = photosSchema(false).safeParse({ ...full, repairVideoUrl: "https://youtu.be/9bZkp7q19f0" });
    expect(a.success && a.data).toMatchObject({ videoUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", repairVideoUrl: "https://youtu.be/9bZkp7q19f0" });
    const b = photosSchema(false).safeParse({ ...full, repairVideoUrl: "" });
    expect(b.success && b.data).toMatchObject({ repairVideoUrl: null });
    const c = photosSchema(false).safeParse(full);
    expect(c.success && c.data).toMatchObject({ repairVideoUrl: null });
  });

  test("the admin and seller edit form checks the repair link the same way", () => {
    const base = listingSchema.shape;
    expect(Object.keys(base)).toContain("repairVideoUrl");
    expect(base.repairVideoUrl.safeParse("").data).toBeNull();
    expect(base.repairVideoUrl.safeParse(" https://vimeo.com/123456789 ").data).toBe("https://vimeo.com/123456789");
    expect(base.repairVideoUrl.safeParse("https://example.com/v").success).toBe(false);
  });

  test("the player accepts exactly the links the form accepts", () => {
    expect(videoEmbed(COLD)?.src).toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
    expect(videoEmbed(REPAIR)?.src).toBe("https://player.vimeo.com/video/123456789");
    expect(videoEmbed("https://example.com/v")).toBeNull();
  });
});

test.describe("the Video tab on the auction page", () => {
  async function listing(videos: { cold?: string | null; repair?: string | null }) {
    const a = await createAuction({ seller: await createUser({ role: "seller" }), status: "live" });
    await service().from("auctions").update({ video_url: videos.cold ?? null, repair_video_url: videos.repair ?? null }).eq("id", a.id);
    return a;
  }

  test("both videos: one tab, Watch cold start opens it, each video asks before it loads", async ({ page, context }) => {
    const a = await listing({ cold: COLD, repair: REPAIR });
    const hits: string[] = [];
    await context.route(/youtube(-nocookie)?\.com|ytimg\.com|vimeo(cdn)?\.com|google\.com/, (r) => {
      hits.push(r.request().url());
      return r.fulfill({ status: 200, contentType: "text/html", body: "<html></html>" });
    });
    await page.goto(`/auctions/${a.id}`);
    const tab = page.getByRole("tab", { name: "Video", exact: true });
    await expect(tab).toBeVisible();
    await expect(page.locator("[data-video]")).toHaveCount(0);
    // Not at the bottom of the page any more: the page has no video section outside the tab.
    await page.getByRole("button", { name: /^Watch cold start/ }).click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    const panel = page.getByRole("tabpanel", { name: "Video" });
    await expect(panel.getByRole("heading", { level: 2, name: "Cold start and walkaround" })).toBeVisible();
    await expect(panel.getByRole("heading", { level: 2, name: "Repair" })).toBeVisible();
    expect(hits).toEqual([]);
    await panel.locator("[data-video='video-heading-cold-start']").getByRole("button", { name: "Play video" }).click();
    await expect(page.locator("iframe[src*='youtube-nocookie.com/embed/dQw4w9WgXcQ']")).toHaveCount(1);
    await expect(page.locator("iframe[src*='vimeo']")).toHaveCount(0);
    await expect(panel.locator("[data-video-placeholder]")).toHaveCount(1);
    await panel.locator("[data-video='video-heading-repair']").getByRole("button", { name: "Play video" }).click();
    await expect(page.locator("iframe[src*='player.vimeo.com/video/123456789']")).toHaveCount(1);
  });

  test("the tab can also be opened directly, and the photo tabs still work", async ({ page }) => {
    const a = await listing({ cold: COLD });
    await page.goto(`/auctions/${a.id}`);
    await page.getByRole("tab", { name: "Video", exact: true }).click();
    const panel = page.getByRole("tabpanel", { name: "Video" });
    await expect(panel.getByRole("heading", { level: 2, name: "Cold start and walkaround" })).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Repair" })).toHaveCount(0);
    await page.getByRole("tab", { name: /^Exterior/ }).click();
    await expect(page.locator("[data-gallery-photo]").first()).toBeVisible();
    await expect(page.getByRole("button", { name: /^Watch cold start/ })).toBeVisible();
  });

  test("only a repair video: the button says Watch repair video", async ({ page }) => {
    const a = await listing({ repair: REPAIR });
    await page.goto(`/auctions/${a.id}`);
    await page.getByRole("button", { name: /^Watch repair video/ }).click();
    const panel = page.getByRole("tabpanel", { name: "Video" });
    await expect(panel.getByRole("heading", { level: 2, name: "Repair" })).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Cold start and walkaround" })).toHaveCount(0);
  });

  test("no video, or a link that is not YouTube or Vimeo: no Video tab and no button", async ({ page }) => {
    for (const videos of [{}, { cold: "https://example.com/v.mp4", repair: "http://youtube.com/watch?v=dQw4w9WgXcQ" }]) {
      const a = await listing(videos);
      await page.goto(`/auctions/${a.id}`);
      await expect(page.getByRole("tab", { name: /^Exterior/ })).toBeVisible();
      await expect(page.getByRole("tab", { name: "Video", exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: /^Watch / })).toHaveCount(0);
    }
  });
});
