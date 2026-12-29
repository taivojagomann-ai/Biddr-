/**
 * The pre-launch gate (DECISIONS.md point 34). While PRELAUNCH_MODE is "on", visitors without the preview cookie
 * see only a "Coming soon" page. Edge-safe (Web Crypto only): the middleware uses it to decide before any page runs.
 * Server-side variables, read at run time: PRELAUNCH_MODE ("on" | "off", default off) and PRELAUNCH_PASSWORD.
 */
export const PREVIEW_COOKIE = "biddr_preview";
export const PREVIEW_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

export function prelaunchOn(): boolean {
  return (process.env.PRELAUNCH_MODE ?? "").trim().toLowerCase() === "on";
}

/** Pages and routes that stay reachable without the cookie (besides "/" which shows Coming soon). */
// The legal pages (/terms, /terms/bidding, /privacy, /cookies) are NOT here: they still hold placeholders, so they are
// gated like every other page until launch (DECISIONS.md point 38).
const EXEMPT_PREFIXES = ["/test", "/auth/"];
const EXEMPT_EXACT = [
  "/api/stripe/webhook",
  // The launch list form on the Coming soon page (DECISIONS.md point 44): the only API route open to the public.
  "/api/launch-signup",
  // The scheduled jobs (they check the CRON_SECRET bearer themselves).
  "/api/stripe/release",
  "/api/stripe/settle",
  "/api/stripe/reauthorize",
  "/api/email/send",
  "/api/listing-checks/purge",
  "/api/reports/purge",
  "/api/account-closure/purge",
  "/api/cancellations/process",
];
const STATIC_FILE = /\.(?:png|jpe?g|webp|svg|ico|gif|avif|woff2?|ttf|css|js|map|txt|webmanifest)$/i;

/** Static assets, the favicon and robots.txt: never gated. */
export function isAsset(pathname: string): boolean {
  return pathname.startsWith("/_next/") || pathname === "/robots.txt" || pathname === "/favicon.ico" || pathname === "/manifest.webmanifest" || STATIC_FILE.test(pathname);
}

/** Routes that work without the cookie. */
export function isExempt(pathname: string): boolean {
  const p = pathname.replace(/\/+$/, "") || "/";
  if (EXEMPT_EXACT.includes(p)) return true;
  return EXEMPT_PREFIXES.some((x) => (x.endsWith("/") ? p.startsWith(x) : p === x || p.startsWith(`${x}/`)));
}

const enc = new TextEncoder();
const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

/**
 * The secret the cookie is signed with. It is NOT the password: a cookie signed with the password alone would let anyone
 * holding a cookie guess the password offline. The key is HMAC(server secret, password), so a new password still ends
 * every old cookie, and the cookie can't be derived from the password without the server's secret. With no server
 * secret at all nothing is signed (the gate stays shut).
 */
function serverSecret(): string {
  return process.env.PRELAUNCH_COOKIE_SECRET || process.env.CRON_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || "";
}

const hmac = async (key: ArrayBuffer | Uint8Array, data: string): Promise<ArrayBuffer> => {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(data));
};

async function sign(password: string, expires: number): Promise<string | null> {
  const secret = serverSecret();
  if (!secret) return null;
  const key = await hmac(enc.encode(secret), `biddr-preview-key:${password}`);
  return hex(await hmac(key, `biddr-preview:${expires}`));
}

/** Same-length strings compared without stopping at the first difference. */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** The cookie value: "<expiry>.<signature>". Signed with a key made from the server's secret and the password (see sign()), so a new password ends every old cookie. */
export async function previewCookieValue(password: string, now = Date.now()): Promise<string> {
  const expires = Math.floor(now / 1000) + PREVIEW_MAX_AGE_SECONDS;
  return `${expires}.${(await sign(password, expires)) ?? "unsigned"}`;
}

export async function hasPreviewAccess(cookieValue: string | undefined, password = process.env.PRELAUNCH_PASSWORD, now = Date.now()): Promise<boolean> {
  if (!cookieValue || !password) return false;
  const [exp, signature] = cookieValue.split(".");
  const expires = Number(exp);
  if (!signature || !Number.isInteger(expires) || expires * 1000 < now) return false;
  const expected = await sign(password, expires);
  return expected !== null && constantTimeEqual(signature, expected);
}
