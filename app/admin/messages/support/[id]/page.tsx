import type { Metadata } from "next";
import { AdminBackLink } from "@/components/admin/page-heading";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LocalDateTime } from "@/components/local-date-time";
import { SupportThreadView } from "@/components/support/support-thread";
import { requireAdmin } from "@/lib/admin";
import type { SupportMessage, SupportThread } from "@/lib/support";
import { replyAsTeam, setSupportStatus } from "../actions";
import { SupportStatusButton } from "./status-button";

export const metadata: Metadata = { title: "Support conversation" };
export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Admin → Messages → Support → one conversation: reply as "Biddr team", close or reopen. */
export default async function AdminSupportThreadPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ctx = await requireAdmin();
  if (!ctx || !UUID_RE.test(params.id)) notFound();
  const { data: thread } = await ctx.db.from("support_threads").select("*").eq("id", params.id).maybeSingle<SupportThread>();
  if (!thread) notFound();
  const [{ data: messages }, { data: member }] = await Promise.all([
    ctx.db.from("support_messages").select("*").eq("thread_id", thread.id).order("created_at", { ascending: true }).returns<SupportMessage[]>(),
    ctx.db.from("profiles").select("username, country").eq("id", thread.user_id).maybeSingle<{ username: string | null; country: string | null }>(),
  ]);
  await ctx.db.from("support_threads").update({ team_last_read_at: new Date().toISOString() }).eq("id", thread.id);
  const memberName = member?.username ?? "Member";

  // The assistant conversation behind each internal note, while it is kept (90 days).
  const chatOf = new Map((messages ?? []).filter((m) => m.internal).map((m) => [m.id, m.chat_id ?? thread.chat_id] as const));
  const chatIds = [...new Set([...chatOf.values()].filter((c): c is string => Boolean(c)))];
  const { data: chatLines } = chatIds.length
    ? await ctx.db
        .from("support_chat_messages")
        .select("chat_id, role, content")
        .in("chat_id", chatIds)
        .order("created_at", { ascending: true })
        .returns<{ chat_id: string; role: "user" | "assistant"; content: string }[]>()
    : { data: [] as { chat_id: string; role: "user" | "assistant"; content: string }[] };
  const transcripts: Record<string, { role: "user" | "assistant"; content: string }[]> = {};
  for (const [noteId, chatId] of chatOf) {
    if (chatId) transcripts[noteId] = (chatLines ?? []).filter((l) => l.chat_id === chatId);
  }

  async function reply(body: string) {
    "use server";
    return replyAsTeam({ threadId: params.id, body });
  }
  async function toggle() {
    "use server";
    return setSupportStatus({ threadId: params.id, status: thread!.status === "open" ? "closed" : "open" });
  }

  return (
    <main className="container max-w-2xl py-8 sm:py-12">
      <AdminBackLink href="/admin/messages?tab=support">Support chats</AdminBackLink>
      <h1 className="mt-2 font-wide text-2xl font-extrabold tracking-tight">Support: {memberName}</h1>
      <p className="mt-1 text-sm text-mute">
        {member?.country ? `${member.country} · ` : ""}Started <LocalDateTime iso={thread.created_at} /> · {thread.status === "open" ? "Open" : "Closed"}
      </p>
      <div className="mt-3">
        <SupportStatusButton closed={thread.status === "closed"} onToggle={toggle} />
      </div>
      <div className="mt-6">
        <SupportThreadView messages={messages ?? []} viewer="team" memberName={memberName} closed={thread.status === "closed"} onReply={reply} transcripts={transcripts} />
      </div>
    </main>
  );
}
