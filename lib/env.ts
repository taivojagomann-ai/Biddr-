/**
 * Which environment this build is (DECISIONS.md point 33). Set NEXT_PUBLIC_APP_ENV to "production" on the live
 * site (branch main, real data, Stripe live mode) and to "staging" on the test site (branch staging, test data,
 * Stripe test mode). Anything else, or nothing, counts as "development" and is treated like staging: the safe
 * side. Read at build time, so it works in server and browser code alike.
 */
export type AppEnv = "production" | "staging" | "development";

export function appEnv(): AppEnv {
  const v = (process.env.NEXT_PUBLIC_APP_ENV ?? "").trim().toLowerCase();
  return v === "production" || v === "staging" ? v : "development";
}

/** True only on the live site. Everything that must not happen on a test site is guarded by this. */
export function isProduction(): boolean {
  return appEnv() === "production";
}
