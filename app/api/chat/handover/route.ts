import { CHAT_HANDOVER_DONE } from "@/lib/chatbot/config";
import { handOver } from "@/lib/support";
import { getAdminSupabase, getServerSupabase } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** POST /api/chat/handover { chatId }: "Talk to the Biddr team" (signed-in members only). */
export async function POST(req: Request): Promise<Response> {
  const {
    data: { user },
  } = await getServerSupabase().auth.getUser();
  if (!user) return Response.json({ error: "Sign in to talk to the Biddr team." }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { chatId?: unknown } | null;
  const chatId = typeof body?.chatId === "string" && UUID_RE.test(body.chatId) ? body.chatId : null;
  const result = await handOver(getAdminSupabase(), user.id, chatId);
  if ("error" in result) return Response.json({ error: result.error }, { status: 409 });
  return Response.json({ message: CHAT_HANDOVER_DONE, threadId: result.threadId, href: `/account/messages/support/${result.threadId}` });
}
