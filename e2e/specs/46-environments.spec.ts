// Area 46: staging and production (DECISIONS.md point 33). The test build runs as a non-production environment
// (NEXT_PUBLIC_APP_ENV is not "production"), so this checks what a staging site must do:
// - robots.txt disallows everything, every page says noindex, nofollow;
// - every page shows the orange "Test environment – payments are not real" banner, which is not fixed to the screen.
// The production side (robots.txt rules, no banner, analytics) is a build-time setting and is described in docs/ENVIRONMENTS.md;
// the build check that keeps live keys off staging is lib/env-check.mjs (npm run check:env).
import { test, expect } from "../support/fixtures";
import { APP_URL } from "../support/env";
// @ts-expect-error plain JavaScript module shared with next.config.mjs
import { checkEnvironment } from "../../lib/env-check.mjs";

test.skip(({ isMobile }) => isMobile, "no layout involved: runs once");

test.describe("a non-production environment", () => {
  test("robots.txt disallows everything", async ({ request }) => {
    const res = await request.get(`${APP_URL}/robots.txt`);
    expect(res.status()).toBe(200);
    const body = await res.text();
    expect(body).toMatch(/User-Agent: \*/i);
    expect(body).toMatch(/Disallow: \/\s*$/m);
    expect(body).not.toMatch(/^Allow:/im);
  });

  test("pages say noindex, nofollow and show the banner at the top, in the page flow", async ({ page }) => {
    for (const path of ["/", "/how-it-works", "/login", "/about"]) {
      await page.goto(path);
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, nofollow");
      const banner = page.getByText("Test environment – payments are not real");
      await expect(banner).toBeVisible();
      const position = await banner.evaluate((el) => {
        let n: HTMLElement | null = el as HTMLElement;
        while (n) {
          const p = getComputedStyle(n).position;
          if (p === "fixed" || p === "sticky") return p;
          n = n.parentElement;
        }
        return "static";
      });
      expect(position).toBe("static");
    }
  });
});

test.describe("the build check (lib/env-check.mjs)", () => {
  const prod = { NEXT_PUBLIC_APP_ENV: "production", STRIPE_SECRET_KEY: "sk_test_x", NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_x" };
  const check = (env: Record<string, string>) => checkEnvironment(env) as string[];

  test("production with test keys is refused, also with the gate half set up", async () => {
    expect(check(prod).join(" ")).toMatch(/TEST key/);
    expect(check({ ...prod, PRELAUNCH_MODE: "on" }).join(" ")).toMatch(/TEST key/);
    expect(check({ ...prod, PRELAUNCH_MODE: "off", PRELAUNCH_PASSWORD: "x".repeat(12) }).join(" ")).toMatch(/TEST key/);
  });

  test("production with test keys is allowed only while the pre-launch gate is on", async () => {
    expect(check({ ...prod, PRELAUNCH_MODE: " ON ", PRELAUNCH_PASSWORD: "x".repeat(12) })).toEqual([]);
  });

  test("the other rules stay: live keys on staging, mixed modes, and live keys on production", async () => {
    expect(check({ NEXT_PUBLIC_APP_ENV: "staging", STRIPE_SECRET_KEY: "sk_live_x", NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_live_x" }).join(" ")).toMatch(/LIVE key/);
    expect(check({ NEXT_PUBLIC_APP_ENV: "production", STRIPE_SECRET_KEY: "sk_live_x", NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_x", PRELAUNCH_MODE: "on", PRELAUNCH_PASSWORD: "x".repeat(12) }).join(" ")).toMatch(/same mode/);
    expect(check({ NEXT_PUBLIC_APP_ENV: "production", STRIPE_SECRET_KEY: "sk_live_x", NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_live_x" })).toEqual([]);
    expect(check({ NEXT_PUBLIC_APP_ENV: "staging", STRIPE_SECRET_KEY: "sk_test_x", NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_x", PRELAUNCH_MODE: "on" })).toEqual([]);
  });
});
