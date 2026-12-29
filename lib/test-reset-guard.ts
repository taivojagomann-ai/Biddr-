/**
 * "Reset for testing" exists on the staging site only (DECISIONS.md point 52). One rule, shared by the button, the
 * route and the tests: allowed only when NEXT_PUBLIC_APP_ENV is exactly "staging" and Stripe runs on a test key.
 * No server-only imports, so the end-to-end tests can call it with made-up values.
 */
export const RESET_MINUTES_DEFAULT = 3;
export const RESET_MINUTES_MAX = 240;

export const RESET_LABEL = "Reset for testing";
export const RESET_CONFIRM = "This deletes all bids, holds, payments and offers for this auction and starts it again. Staging only.";

export function testResetAllowed(appEnv: string | undefined, stripeKey: string | undefined): boolean {
  return (appEnv ?? "").trim().toLowerCase() === "staging" && (stripeKey ?? "").startsWith("sk_test_");
}

/** The button's rule (browser and server both read NEXT_PUBLIC_APP_ENV; the Stripe key is only checked on the server). */
export function testResetVisible(appEnv: string | undefined): boolean {
  return (appEnv ?? "").trim().toLowerCase() === "staging";
}

/** The answer a refused call gets. */
export function testResetRefusal(): Response {
  return Response.json({ error: "Reset for testing is only available on the staging site." }, { status: 403 });
}
