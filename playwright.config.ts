import { defineConfig, devices } from "@playwright/test";

// Accessibility test: builds the app against a mock Supabase (tests/a11y/mock-supabase.mjs)
// and scans every page with axe. Run with `npm run test:a11y`.
const MOCK_PORT = 54329;
const APP_PORT = 3210;

export default defineConfig({
  testDir: "tests/a11y",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${APP_PORT}`,
    trace: "off",
    timezoneId: "Europe/Tallinn",
    locale: "en-GB",
    // "Reject" saved, so the cookie banner doesn't cover the pages. The banner itself is scanned in its own test.
    storageState: { cookies: [{ name: "biddr_consent", value: "denied", domain: "127.0.0.1", path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" }], origins: [] },
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "phone", use: { ...devices["Pixel 7"] } },
  ],
  webServer: [
    {
      command: "node tests/a11y/mock-supabase.mjs",
      url: `http://127.0.0.1:${MOCK_PORT}/storage/v1/object/public/ping.png`,
      env: { MOCK_SUPABASE_PORT: String(MOCK_PORT) },
      reuseExistingServer: !process.env.CI,
    },
    {
      // The support assistant's stand-in for the Anthropic API (streaming).
      command: "node tests/mocks/anthropic-chat.mjs",
      url: "http://127.0.0.1:54331/health",
      env: { MOCK_CHAT_PORT: "54331" },
      reuseExistingServer: !process.env.CI,
    },
    {
      // Builds into .next with the mock's URL baked in: run `npm run build` again before using .next for anything else.
      command: `npm run build && npx next start -p ${APP_PORT} -H 127.0.0.1`,
      url: `http://127.0.0.1:${APP_PORT}/login`,
      timeout: 300_000,
      reuseExistingServer: !process.env.CI,
      env: {
        NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${MOCK_PORT}`,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "a11y-anon-key",
        SUPABASE_SERVICE_ROLE_KEY: "a11y-service-role-key",
        NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_a11y",
        STRIPE_SECRET_KEY: "sk_test_a11y",
        NEXT_TELEMETRY_DISABLED: "1",
        ENABLE_DEMO_DATA: "true",
        CHATBOT_ANTHROPIC_BASE_URL: "http://127.0.0.1:54331",
        CHATBOT_ANTHROPIC_API_KEY: "sk-ant-e2e-chat",
        SUPPORT_EMAIL: "support@biddr.test",
        NEXT_PUBLIC_GA_MEASUREMENT_ID: "G-A11YTEST12",
        NEXT_PUBLIC_ANALYTICS_IN_TESTS: "true",
      },
    },
  ],
});
