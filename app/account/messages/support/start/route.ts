import { NextResponse } from "next/server";
import { loginPath } from "@/lib/login";
import { openSupportThread } from "@/lib/support";
import { getAdminSupabase, getServerSupabase } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /account/messages/support/start?chat=… : the "Contact the Biddr team" link under the
 * assistant's answers. Opens the member's open conversation with the team (or starts one, with
 * the assistant chat attached for admins), then goes to it with the reply box focused.
 */
export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const chat = url.searchParams.get("chat");
  const chatId = chat && UUID_RE.test(chat) ? chat : null;
  const here = `/account/messages/support/start${chatId ? `?chat=${chatId}` : ""}`;
  const {
    data: { user },
  } = await getServerSupabase().auth.getUser();
  if (!user) return NextResponse.redirect(new URL(loginPath(here), url));

  const result = await openSupportThread(getAdminSupabase(), user.id, chatId);
  if ("error" in result) {
    const where = result.limit ? "limit" : "error";
    return NextResponse.redirect(new URL(`/account/messages?support=${where}`, url));
  }
  return NextResponse.redirect(new URL(`/account/messages/support/${result.threadId}?focus=reply`, url));
}
