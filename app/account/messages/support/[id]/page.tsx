import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { SupportThreadView } from "@/components/support/support-thread";
import { loginPath } from "@/lib/login";
import { TEAM_NAME, type SupportMessage, type SupportThread } from "@/lib/support";
import { getAdminSupabase, getServerSupabase } from "@/lib/supabase/server";
import { replyToTeam } from "../actions";

export const metadata: Metadata = { title: "Support conversation" };
export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A member's conversation with the Biddr team (DECISIONS.md point 19). */
export default async function SupportThreadPage(
  props: { params: Promise<{ id: string }>; searchParams: Promise<{ focus?: string }> }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const supabase = getServerSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(loginPath(`/account/messages/support/${params.id}`));
  if (!UUID_RE.test(params.id)) notFound();

  // RLS: only the member's own thread and its messages.
  const { data: thread } = await supabase.from("support_threads").select("*").eq("id", params.id).maybeSingle<SupportThread>();
  if (!thread) notFound();
  // RLS also hides the admins' internal notes from the member.
  const { data: messages } = await supabase
    .from("support_messages")
    .select("*")
    .eq("thread_id", thread.id)
    .order("created_at", { ascending: true })
    .returns<SupportMessage[]>();
  // Read now.
  await getAdminSupabase().from("support_threads").update({ user_last_read_at: new Date().toISOString() }).eq("id", thread.id).eq("user_id", user.id);

  async function reply(body: string) {
    "use server";
    return replyToTeam({ threadId: params.id, body });
  }

  return (
    <main className="container max-w-2xl py-10">
      <Link href="/account/messages" className="inline-flex min-h-11 items-center gap-1 text-sm text-mute hover:text-chalk">
        <ArrowLeft aria-hidden className="size-4" /> Messages
      </Link>
      <h1 className="mt-2 font-wide text-2xl font-extrabold tracking-tight">Conversation with the {TEAM_NAME}</h1>
      <p className="mt-1 text-sm text-mute">The team usually replies within a working day. You&apos;ll get a notification when they do.</p>
      <div className="mt-6">
        <SupportThreadView messages={messages ?? []} viewer="member" memberName="You" closed={thread.status === "closed"} onReply={reply} autoFocus={searchParams.focus === "reply"} />
      </div>
    </main>
  );
}
