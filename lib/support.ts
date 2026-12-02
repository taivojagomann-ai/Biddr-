import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Support conversations with the Biddr team (DECISIONS.md point 19, migration 0040): a
 * member's thread that every admin can answer, shown as "Biddr team". Started from the
 * assistant ("Talk to the Biddr team") with a short summary of the last exchange. Every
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

/** Starts a support thread from an assistant chat. Returns the thread id, or an error message. */
export async function handOver(
  db: SupabaseClient,
  userId: string,
  chatId: string | null,
  /** What the member had typed in the assistant (already masked): sent to the team as their first message. */
  note: string | null = null,
): Promise<{ threadId: string } | { error: string }> {
  if (chatId) {
    const { data: chat } = await db.from("support_chats").select("id, user_id").eq("id", chatId).maybeSingle<{ id: string; user_id: string | null }>();
    if (!chat || chat.user_id !== userId) return { error: "This conversation isn't yours. Reload the page." };
  }

  const { count } = await db
    .from("support_threads")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .gte("created_at", new Date(Date.now() - 86_400_000).toISOString());
  if ((count ?? 0) >= HANDOVERS_PER_DAY) return { error: "You've already contacted the team several times today. They'll reply in Messages." };

  // The last question and answer (stored masked) as a short summary for the team.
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
  const answer = last?.find((m) => m.role === "assistant" && !m.failed && m.content)?.content ?? "";
  const fromChat = question
    ? ["From the assistant chat:", `Question: ${clip(question, 600)}`, `Assistant: ${answer ? clip(answer, 600) : "(no answer)"}`].join("\n")
    : null;
  const text = note?.trim() || null;
  // The member's own words first (if they typed any), then the assistant chat as context.
  const firstMessage = [text, fromChat].filter(Boolean).join("\n\n") || "The member asked to talk to the Biddr team from the assistant, without a question yet.";
  const summary = text ? clip(text, 600) : (fromChat ?? firstMessage);

  const now = new Date().toISOString();
  const { data: thread, error } = await db
    .from("support_threads")
    .insert({ user_id: userId, chat_id: chatId, summary, last_message_at: now, user_last_read_at: now })
    .select("id")
    .single<{ id: string }>();
  if (error || !thread) return { error: "That didn't work. Please try again." };
  await db.from("support_messages").insert({ thread_id: thread.id, sender_id: userId, sender_role: "member", body: clip(firstMessage, 4000) });
  if (chatId) await db.from("support_chats").update({ handed_over_at: now }).eq("id", chatId);

  const admins = (await adminIds(db)).filter((id) => id !== userId);
  if (admins.length) {
    await db.from("notifications").insert(admins.map((id) => ({ user_id: id, type: "support_handover", data: { thread_id: thread.id } })));
  }
  return { threadId: thread.id };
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
