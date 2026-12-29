import "server-only";
import { headers } from "next/headers";

/**
 * Where a detail page's back link goes: the list the admin came from, with its filters (for example
 * /admin/auctions?tab=live&requests=1), when the browser says they came from that list; otherwise the
 * item's own tab. Only the path and query of the same list are ever used, never a whole address from the header.
 */
export async function backToList(listPath: string, fallback: string): Promise<string> {
  const h = await headers();
  const referer = h.get("referer");
  const host = h.get("host");
  if (!referer || !host) return fallback;
  try {
    const url = new URL(referer);
    if (url.host !== host || url.pathname !== listPath) return fallback;
    return `${url.pathname}${url.search}`;
  } catch {
    return fallback;
  }
}
