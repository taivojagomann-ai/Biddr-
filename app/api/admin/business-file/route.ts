import { requireAdmin } from "@/lib/admin";
import { BUSINESS_BUCKET } from "@/lib/business";

export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Signed links last one minute: long enough to open, too short to share. */
const SIGNED_URL_SECONDS = 60;

/**
 * Admin-only. /api/admin/business-file?user=<id> redirects to a short-lived signed URL of the seller's
 * private authorisation file. The path comes from business_profiles, never from the request.
 */
export async function GET(request: Request): Promise<Response> {
  const ctx = await requireAdmin();
  if (!ctx) return new Response("Not found", { status: 404 });

  const userId = new URL(request.url).searchParams.get("user") ?? "";
  if (!UUID_RE.test(userId)) return new Response("This link is broken. Reload the admin page.", { status: 400 });

  const { data } = await ctx.db.from("business_profiles").select("authorisation_path").eq("user_id", userId).maybeSingle<{ authorisation_path: string | null }>();
  if (!data?.authorisation_path) return new Response("This file no longer exists.", { status: 404 });

  const { data: signed, error } = await ctx.db.storage.from(BUSINESS_BUCKET).createSignedUrl(data.authorisation_path, SIGNED_URL_SECONDS);
  if (error || !signed?.signedUrl) return new Response("We couldn't open this file. Try again.", { status: 502 });

  return new Response(null, {
    status: 302,
    headers: { Location: signed.signedUrl, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}
