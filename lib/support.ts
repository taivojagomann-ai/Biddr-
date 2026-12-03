import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Support conversations with the Biddr team (DECISIONS.md point 19, migration 0040): a
 * member's thread that every admin can answer, shown as "Biddr team". Opened from the
 * assistant's contact link, with the assistant chat attached as an internal note for admins only. Every
 * write goes through the service role after the caller was checked.
 */
export interface SupportThread {
  id: string;
  user_id: string;
  chat_id: string | null;
  summary: string;
  status: "open" | "closed";
  created_at: string;
  last_message_at: string;
  user_last_read_at: string | null;
  team_last_read_at: string | null;
}

export interface SupportMessage {
  id: string;
  thread_id: string;
  sender_id: string | null;
  sender_role: "member" | "team";
  body: string;
  /** Admins only: a note for the team, never shown to the member. */
  internal: boolean;
  created_at: string;
}

export const TEAM_NAME = "Biddr team";
/** Handovers a member can start per day. */
export const HANDOVERS_PER_DAY = 3;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

async function adminIds(db: SupabaseClient): Promise<string[]> {
  const { data } = await db.from("profiles").select("id").eq("role", "admin").returns<{ id: string }[]>();
  return (data ?? []).map((a) => a.id);
}

/** The member's open conversation with the team, reused; otherwise a new one (limited per day). */
export async function openSupportThread(
  db: SupabaseClient,
  userId: string,
  chatId: string | null,
): Promise<{ threadId: string } | { error: string; limit?: boolean }> {
  if (chatId) {
    const { data: chat } = await db.from("support_chats").select("id, user_id").eq("id", chatId).maybeSingle<{ id: string; user_id: string | null }>();
    if (!chat || chat.user_id !== userId) return { error: "This conversation isn't yours. Reload the page." };
  }

  const { data: open } = await db
    .from("support_threads")
    .select("id")
    .eq("user_id", userId)
    .eq("status", "open")
    .order("last_message_at", { ascending: false })
    .limit(1)
    .returns<{ id: string }[]>();
  if (open?.[0]) {
    if (chatId) await attachChatNote(db, userId, chatId, open[0].id);
    return { threadId: open[0].id };
  }

  const { count } = await db
    .from("support_threads")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .gte("created_at", new Date(Date.now() - 86_400_000).toISOString());
  if ((count ?? 0) >= HANDOVERS_PER_DAY) return { error: "You've already contacted the team several times today. They'll reply in Messages.", limit: true };

  // The last question and answer (stored masked) as a short summary for the team's list.
  const { data: last } = chatId
    ? await db
        .from("support_chat_messages")
        .select("role, content, failed")
        .eq("chat_id", chatId)
        .order("created_at", { ascending: false })
        .limit(6)
        .returns<{ role: "user" | "assistant"; content: string; failed: boolean }[]>()
    : { data: [] as { role: "user" | "assistant"; content: string; failed: boolean }[] };
  const question = last?.find((m) => m.role === "user")?.content ?? "";
  const summary = question ? `Question from the assistant chat: ${clip(question, 500)}` : "Opened from the assistant's contact link.";

  const now = new Date().toISOString();
  const { data: thread, error } = await db
    .from("support_threads")
    .insert({ user_id: userId, chat_id: chatId, summary, last_message_at: now, user_last_read_at: now })
    .select("id")
    .single<{ id: string }>();
  if (error || !thread) return { error: "That didn't work. Please try again." };
  if (chatId) await attachChatNote(db, userId, chatId, thread.id);

  const admins = (await adminIds(db)).filter((id) => id !== userId);
  if (admins.length) {
    await db.from("notifications").insert(admins.map((id) => ({ user_id: id, type: "support_handover", data: { thread_id: thread.id } })));
  }
  return { threadId: thread.id };
}

/**
 * The assistant chat as an internal note in the thread, once per chat, so the team has the
 * context. Visible to admins only (migration 0041: members' reads exclude internal notes).
 */
async function attachChatNote(db: SupabaseClient, userId: string, chatId: string, threadId: string): Promise<void> {
  const { data: chat } = await db.from("support_chats").select("handed_over_at").eq("id", chatId).maybeSingle<{ handed_over_at: string | null }>();
  if (!chat || chat.handed_over_at) return;
  const { data: rows } = await db
    .from("support_chat_messages")
    .select("role, content")
    .eq("chat_id", chatId)
    .order("created_at", { ascending: true })
    .limit(40)
    .returns<{ role: "user" | "assistant"; content: string }[]>();
  const transcript = (rows ?? []).map((m) => `${m.role === "user" ? "Member" : "Assistant"}: ${m.content}`).join("\n\n");
  const body = transcript
    ? clip(`Assistant chat, for context (internal note, the member can't see this):\n\n${transcript}`, 4000)
    : "The member asked for the Biddr team from the assistant (internal note: no chat history).";
  await db.from("support_messages").insert({ thread_id: threadId, sender_id: userId, sender_role: "member", body, internal: true });
  await db.from("support_chats").update({ handed_over_at: new Date().toISOString() }).eq("id", chatId);
}

/** A member's reply in their thread: the admins are told (once until someone reads it). */
export async function memberReply(db: SupabaseClient, userId: string, threadId: string, body: string): Promise<{ ok: true } | { error: string }> {
  const { data: t } = await db.from("support_threads").select("*").eq("id", threadId).maybeSingle<SupportThread>();
  if (!t || t.user_id !== userId) return { error: "This conversation isn't yours." };
  if (t.status === "closed") return { error: "This conversation is closed. Start a new one from the assistant." };
  const now = new Date().toISOString();
  await db.from("support_messages").insert({ thread_id: threadId, sender_id: userId, sender_role: "member", body });
  await db.from("support_threads").update({ last_message_at: now, user_last_read_at: now }).eq("id", threadId);
  const admins = (await adminIds(db)).filter((id) => id !== userId);
  const { data: open } = await db
    .from("notifications")
    .select("user_id")
    .eq("type", "support_message")
    .is("read_at", null)
    .contains("data", { thread_id: threadId })
    .returns<{ user_id: string }[]>();
  const already = new Set((open ?? []).map((n) => n.user_id));
  const toTell = admins.filter((id) => !already.has(id));
  if (toTell.length) await db.from("notifications").insert(toTell.map((id) => ({ user_id: id, type: "support_message", data: { thread_id: threadId } })));
  return { ok: true };
}

/** An admin's reply as "Biddr team": the member is told. */
export async function teamReply(db: SupabaseClient, adminId: string, threadId: string, body: string): Promise<{ ok: true } | { error: string }> {
  const { data: t } = await db.from("support_threads").select("*").eq("id", threadId).maybeSingle<SupportThread>();
  if (!t) return { error: "This conversation no longer exists." };
  const now = new Date().toISOString();
  await db.from("support_messages").insert({ thread_id: threadId, sender_id: adminId, sender_role: "team", body });
  await db.from("support_threads").update({ last_message_at: now, team_last_read_at: now, status: "open" }).eq("id", threadId);
  await db.from("notifications").insert({ user_id: t.user_id, type: "support_reply", data: { thread_id: threadId } });
  return { ok: true };
}
