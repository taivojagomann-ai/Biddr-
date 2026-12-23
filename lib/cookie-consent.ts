/**
 * Cookie consent for the optional analytics cookies (Privacy Policy section 7).
 * Client-safe: no server-only imports. The choice is kept in one first-party cookie that is
 * never sent anywhere on purpose (it is only read by the browser code), so it is itself a
 * strictly necessary cookie that remembers the visitor's choice.
 */
import { isProduction } from "@/lib/env";

export const CONSENT_COOKIE = "biddr_consent";
export type ConsentChoice = "granted" | "denied";
/** 12 months (Cookie Policy section 1): after that the visitor is asked again. */
export const CONSENT_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;
/** Google Analytics cookies last up to 13 months (Cookie Policy section 2), GA's default is 2 years. */
export const GA_COOKIE_EXPIRES_SECONDS = 60 * 60 * 24 * 395;
/** Fired on window to open the settings panel again (the footer's "Cookie settings"). */
export const OPEN_COOKIE_SETTINGS_EVENT = "biddr:cookie-settings";
/** GA4 measurement ID, e.g. G-XXXXXXXXXX. Empty: no analytics are loaded and there is nothing to choose. */
export const GA_MEASUREMENT_ID = (process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID ?? "").trim();
const GA_ID_PATTERN = /^G-[A-Z0-9]{4,20}$/;
/**
 * Analytics run only on the live site (NEXT_PUBLIC_APP_ENV=production, DECISIONS.md point 33), so test visits never
 * reach the real Google Analytics property. NEXT_PUBLIC_ANALYTICS_IN_TESTS=true is for the automated tests only: they
 * run as a non-production build and still need the cookie choice.
 */
export function analyticsConfigured(): boolean {
  const allowed = isProduction() || process.env.NEXT_PUBLIC_ANALYTICS_IN_TESTS === "true";
  return allowed && GA_ID_PATTERN.test(GA_MEASUREMENT_ID);
}

export function readConsent(cookieString: string): ConsentChoice | null {
  const m = cookieString.match(new RegExp(`(?:^|;\\s*)${CONSENT_COOKIE}=(granted|denied)(?:;|$)`));
  return (m?.[1] as ConsentChoice | undefined) ?? null;
}

export function writeConsent(choice: ConsentChoice): void {
  const secure = typeof location !== "undefined" && location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${CONSENT_COOKIE}=${choice}; Max-Age=${CONSENT_MAX_AGE_SECONDS}; Path=/; SameSite=Lax${secure}`;
}

/** Deletes the Google Analytics cookies (_ga, _ga_<ID>) on this host and its parent domains. */
export function clearAnalyticsCookies(): void {
  const names = document.cookie.split(";").map((c) => c.split("=")[0]!.trim()).filter((n) => n === "_ga" || n.startsWith("_ga_") || n === "_gid" || n.startsWith("_gat"));
  const parts = location.hostname.split(".");
  const domains = [undefined, ...parts.map((_, i) => parts.slice(i).join(".")).filter((d) => d.includes("."))];
  for (const name of names) {
    for (const d of domains) {
      document.cookie = `${name}=; Max-Age=0; Path=/${d ? `; Domain=${d}` : ""}`;
    }
  }
}
