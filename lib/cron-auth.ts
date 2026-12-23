import { createHash, timingSafeEqual } from "node:crypto";

const digest = (s: string) => createHash("sha256").update(s).digest();

/**
 * The check for the scheduled-job routes (pg_cron through call_app_job, DECISIONS.md point 36): the request must carry
 * "Authorization: Bearer <CRON_SECRET>". Both sides are trimmed (a space or line break pasted along with the secret into
 * Vercel or the Supabase Vault must not lock the jobs out) and compared in constant time.
 *
 * Returns null when the request may go on, else the 401 response. On a 401 one line goes to the server log (Vercel logs)
 * saying which check failed. Never the secret itself, only whether it is there and how long each side is.
 */
export function cronUnauthorized(req: Request, route: string): Response | null {
  const secret = (process.env.CRON_SECRET ?? "").trim();
  const header = req.headers.get("authorization");
  let reason: string | null = null;

  if (!secret) reason = "CRON_SECRET is not set in this deployment's environment";
  else if (header === null) reason = "no Authorization header";
  else if (!/^Bearer /i.test(header)) reason = "the Authorization header is not a Bearer token";
  else {
    const token = header.slice(7).trim();
    if (timingSafeEqual(digest(token), digest(secret))) return null;
    reason = `the Bearer token does not match CRON_SECRET (token ${token.length} characters, CRON_SECRET ${secret.length} characters)`;
  }

  console.warn(`cron 401 on ${route}: ${reason}`);
  return new Response("Unauthorized", { status: 401 });
}
