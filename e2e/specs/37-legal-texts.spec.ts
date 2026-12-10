// Area 37: the legal texts are published as written (docs/terms-final.txt).
// - /terms, /terms/bidding and /privacy show every line of their document, unchanged, in order.
// - Sections are headings; no version label or draft note; "Last updated" comes from the publication.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "../support/fixtures";

test.skip(({ isMobile }) => isMobile, "server-rendered text");

const norm = (s: string) => s.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/^\* /, "").replace(/\s+/g, " ").trim();

/** The lines of one document in docs/terms-final.txt (between its title and the next document). */
function lines(title: string, next: string | null): string[] {
  const all = readFileSync(join(process.cwd(), "docs", "terms-final.txt"), "utf8").split("\n");
  const start = all.findIndex((l, i) => l.trim() === title && all[i + 1]?.startsWith("Last updated"));
  const end = next ? all.findIndex((l, i) => i > start && l.trim() === next && all[i + 1]?.startsWith("Last updated")) : all.length;
  return all.slice(start + 2, end).map(norm).filter(Boolean);
}

const DOCS = [
  { path: "/terms", h1: "Terms and Conditions", from: "Terms and Conditions", next: "Bidding Terms", sections: 22 },
  { path: "/terms/bidding", h1: "Bidding Terms", from: "Bidding Terms", next: "Privacy Policy", sections: 12 },
  { path: "/privacy", h1: "Privacy Policy", from: "Privacy Policy", next: null, sections: 11 },
];

for (const d of DOCS) {
  test(`${d.path} shows ${d.h1} word for word`, async ({ page }) => {
    await page.goto(d.path);
    await expect(page.getByRole("heading", { level: 1, name: d.h1 })).toBeVisible();
    await expect(page.locator("main h2")).toHaveCount(d.sections);
    const text = norm(await page.locator("main").innerText());
    let at = 0;
    for (const line of lines(d.from, d.next)) {
      const found = text.indexOf(line, at);
      expect(found, `missing or out of order: ${line.slice(0, 80)}`).toBeGreaterThanOrEqual(0);
      at = found + line.length;
    }
    // No version label or draft note (the texts themselves may use the words).
    expect(text).not.toMatch(/Version:|Draft\./);
    await expect(page.locator("main a[href^='mailto:']").first()).toBeVisible();
  });
}

test("the terms are dated by their publication", async ({ page }) => {
  await page.goto("/terms");
  await expect(page.getByText(/^Last updated: \d{1,2} \w+ \d{4}$/)).toBeVisible();
});
