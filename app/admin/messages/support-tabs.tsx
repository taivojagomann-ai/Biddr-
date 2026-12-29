import Link from "next/link";
import { AdminPageHeading } from "@/components/admin/page-heading";
import { LocalDateTime } from "@/components/local-date-time";
import type { requireAdmin } from "@/lib/admin";
import { isUnread } from "@/lib/messages";
import type { SupportThread } from "@/lib/support";
import { cn } from "@/lib/utils";

/** Support conversations, newest activity first; the ones waiting for the team are marked. */
export async function SupportList({ ctx }: { ctx: NonNullable<Awaited<ReturnType<typeof requireAdmin>>> }) {
  const { data: threads } = await ctx.db.from("support_threads").select("*").order("last_message_at", { ascending: false }).limit(200).returns<SupportThread[]>();
  const ids = [...new Set((threads ?? []).map((t) => t.user_id))];
  const { data: people } = ids.length
    ? await ctx.db.from("profiles").select("id, username").in("id", ids).returns<{ id: string; username: string | null }[]>()
    : { data: [] };
  const name = new Map((people ?? []).map((p) => [p.id, p.username ?? "Member"]));
  // The preview is the member's latest message (not the internal note).
  const latest = new Map(
    await Promise.all(
      (threads ?? []).map(async (t) => {
        const { data } = await ctx.db
          .from("support_messages")
          .select("body")
          .eq("thread_id", t.id)
          .eq("sender_role", "member")
          .eq("internal", false)
          .order("created_at", { ascending: false })
          .limit(1)
          .returns<{ body: string }[]>();
        return [t.id, data?.[0]?.body ?? "No message from the member yet."] as const;
      }),
    ),
  );
  return (
    <section aria-labelledby="support-list">
      <div id="support-list">
        <AdminPageHeading title="Support conversations" count={(threads ?? []).length}>
          Members who asked the assistant to talk to the Biddr team. Every admin can reply; members see the reply from &quot;Biddr team&quot;.
        </AdminPageHeading>
      </div>
      {(threads ?? []).length === 0 ? (
        <p className="mt-6 rounded-lg border border-line bg-panel p-4 text-sm text-mute">No support conversations yet.</p>
      ) : (
        <ul className="mt-6 divide-y divide-line rounded-lg border border-line bg-panel" data-admin-support>
          {(threads ?? []).map((t) => {
            const waiting = t.status === "open" && isUnread(t.last_message_at, t.team_last_read_at);
            return (
              <li key={t.id}>
                <Link href={`/admin/messages/support/${t.id}`} className="flex min-h-11 flex-col gap-0.5 p-3 hover:bg-asphalt/40 sm:p-4">
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className={cn(waiting ? "font-bold" : "font-semibold")}>{name.get(t.user_id) ?? "Member"}</span>
                    <span className="text-xs text-mute">
                      {t.status === "closed" ? "Closed" : waiting ? "Waiting for the team" : "Answered"} · <LocalDateTime iso={t.last_message_at} />
                    </span>
                  </span>
                  <span className="line-clamp-2 text-sm text-mute">{latest.get(t.id)}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
