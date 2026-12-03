import { CHAT_ERRORS, CHAT_HANDOVER_DONE, CHAT_MAX_CHARS } from "@/lib/chatbot/config";
import { maskSensitive } from "@/lib/chatbot/sensitive";
import { handOver } from "@/lib/support";
import { getAdminSupabase, getServerSupabase } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** POST /api/chat/handover { chatId?, message? }: "Talk to the Biddr team" (signed-in members only), with what they had typed. */
export async function POST(req: Request): Promise<Response> {
  const {
    data: { user },
  } = await getServerSupabase().auth.getUser();
  if (!user) return Response.json({ error: "Sign in to talk to the Biddr team." }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { chatId?: unknown; message?: unknown } | null;
  const chatId = typeof body?.chatId === "string" && UUID_RE.test(body.chatId) ? body.chatId : null;
  // What the member had typed but not sent to the assistant goes to the team instead (masked, like every chat message).
  const typed = typeof body?.message === "string" ? body.message.trim() : "";
  if (typed.length > CHAT_MAX_CHARS) return Response.json({ error: CHAT_ERRORS.too_long }, { status: 400 });
  const result = await handOver(getAdminSupabase(), user.id, chatId, typed ? maskSensitive(typed).text : null);
  if ("error" in result) return Response.json({ error: result.error }, { status: 409 });
  return Response.json({ message: CHAT_HANDOVER_DONE, threadId: result.threadId, href: `/account/messages/support/${result.threadId}` });
}
