import { defineConfig, devices } from "@playwright/test";
import { GATE_PASSWORD, GATE_PORT, GATE_URL } from "./e2e/support/env";
import { ANON_KEY, APP_PORT, APP_URL, CRON_SECRET, SERVICE_ROLE_KEY, STRIPE_MOCK_PORT, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, SUPABASE_URL } from "./e2e/support/env";

/** The app's settings for the tests, shared by both servers below. */
const appEnv = {
  NEXT_DIST_DIR: ".next-e2e",
  NEXT_PUBLIC_SUPABASE_URL: SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: ANON_KEY,
  SUPABASE_SERVICE_ROLE_KEY: SERVICE_ROLE_KEY,
  NEXT_PUBLIC_SITE_URL: APP_URL,
  // The test site is a staging site (DECISIONS.md point 52: "Reset for testing" exists only there). Staging and development behave the same otherwise.
  NEXT_PUBLIC_APP_ENV: "staging",
  // A made-up GA4 ID so the cookie banner and Consent Mode can be tested; the Google script is stubbed in the tests.
  NEXT_PUBLIC_GA_MEASUREMENT_ID: "G-E2ETEST123",
  NEXT_PUBLIC_ANALYTICS_IN_TESTS: "true",
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_e2eonly",
  STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET,
  E2E_STRIPE_MOCK: "true",
  E2E_STRIPE_MOCK_PORT: String(STRIPE_MOCK_PORT),
  CRON_SECRET,
  // Emails go to the local mail catcher (Mailpit's SMTP port, see supabase/config.toml).
  SMTP_HOST: process.env.E2E_SMTP_HOST ?? "127.0.0.1",
  SMTP_PORT: process.env.E2E_SMTP_PORT ?? "54325",
  SMTP_SECURE: "false",
  EMAIL_FROM: "Biddr <noreply@biddr.test>",
  ENABLE_DEMO_DATA: "true",
  NEXT_TELEMETRY_DISABLED: "1",
  // Fake-listing checks: the local mock (e2e/mock-apis.mjs) with test-only keys.
  ANTHROPIC_BASE_URL: "http://127.0.0.1:54330",
  ANTHROPIC_API_KEY: "sk-ant-e2e-only",
  GOOGLE_VISION_BASE_URL: "http://127.0.0.1:54330",
  GOOGLE_VISION_API_KEY: "e2e-vision-key",
  // EU VIES VAT check: the same mock (numbers ending in 0 are invalid, in 9 unavailable).
  VIES_API_URL: "http://127.0.0.1:54330",
  // The support assistant uses the same mock (ANTHROPIC_BASE_URL / ANTHROPIC_API_KEY as its fallback).
  SUPPORT_EMAIL: "support@biddr.test",
};

// End-to-end tests against the local Supabase stack (`npx supabase start`) and
// stripe-mock. Never touches the production database, real users or real payments.
// Run with `npm run test:e2e`; see TESTING.md.
export default defineConfig({
  testDir: "e2e/specs",
  globalSetup: "./e2e/global-setup.ts",
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: process.env.CI ? 2 : 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI
    ? [["list"], ["html", { outputFolder: "e2e-report", open: "never" }]]
    : [["list"], ["html", { outputFolder: "e2e-report", open: "never" }]],
  use: {
    baseURL: APP_URL,
    // A fake camera for the live challenge (getUserMedia without a real device or prompt).
    launchOptions: { args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] },
    locale: "en-GB",
    // Every test starts with "Reject" saved so the cookie banner never covers a button. Spec 41 clears it.
    storageState: { cookies: [{ name: "biddr_consent", value: "denied", domain: "localhost", path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" }], origins: [] },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "desktop-berlin",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, timezoneId: "Europe/Berlin" },
      testIgnore: [/14-demo-data/],
    },
    {
      name: "phone-tallinn",
      use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 }, timezoneId: "Europe/Tallinn" },
      // Database-only and server checks don't depend on the screen: run them once.
      testIgnore: [/01-database-security/, /11-lifecycle/, /14-demo-data/],
    },
    {
      // Tests that change data other tests rely on (removing all demo data) run
      // alone, after everything else has finished.
      name: "after-all",
      testMatch: /14-demo-data/,
      dependencies: ["desktop-berlin", "phone-tallinn"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, timezoneId: "Europe/Berlin" },
    },
  ],
  webServer: [
    {
      // Stand-ins for the Anthropic and Google Vision APIs (fake-listing checks): no real keys, network or cost.
      command: "node e2e/mock-apis.mjs",
      url: "http://127.0.0.1:54330/health",
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `npx next build && npx next start -p ${APP_PORT}`,
      url: `${APP_URL}/login`,
      timeout: 600_000,
      reuseExistingServer: !process.env.CI,
      env: appEnv,
    },
    {
      // The same build with the pre-launch gate switched on (spec 47). PRELAUNCH_MODE is read at run time, so no second build.
      command: `bash -c 'until curl -sf ${APP_URL}/login > /dev/null; do sleep 2; done; npx next start -p ${GATE_PORT}'`,
      url: `${GATE_URL}/test`,
      timeout: 600_000,
      reuseExistingServer: !process.env.CI,
      env: { ...appEnv, PRELAUNCH_MODE: "on", PRELAUNCH_PASSWORD: GATE_PASSWORD },
    },
  ],
});
