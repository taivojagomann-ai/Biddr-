import Link from "next/link";
import { LocalDateTime } from "@/components/local-date-time";
import type { requireAdmin } from "@/lib/admin";
import { isUnread } from "@/lib/messages";
import type { SupportThread } from "@/lib/support";
import { cn } from "@/lib/utils";

/** Admin → Messages tabs: reported conversations, and support conversations with members (DECISIONS.md point 19). */
export function MessagesTabs({ active, openSupport }: { active: "reported" | "support"; openSupport: number }) {
  const tab = (key: "reported" | "support", href: string, label: React.ReactNode) => (
    <Link
      href={href}
      aria-current={active === key ? "page" : undefined}
      className={cn(
        "inline-flex min-h-11 items-center gap-2 rounded-full border px-4 text-sm",
        active === key ? "border-chalk font-semibold" : "border-field text-mute hover:text-chalk",
      )}
    >
      {label}
    </Link>
  );
  return (
    <nav aria-label="Messages" className="mt-4 flex flex-wrap gap-2">
      {tab("reported", "/admin/messages", "Reported")}
      {tab(
        "support",
        "/admin/messages?tab=support",
        <>
          Support
          <span className={cn("rounded-full px-2 py-0.5 text-xs tabular", openSupport ? "bg-signal text-asphalt" : "bg-line text-chalk")}>{openSupport}</span>
        </>,
      )}
    </nav>
  );
}

/** Support conversations, newest activity first; the ones waiting for the team are marked. */
export async function SupportList({ ctx }: { ctx: NonNullable<Awaited<ReturnType<typeof requireAdmin>>> }) {
  const { data: threads } = await ctx.db.from("support_threads").select("*").order("last_message_at", { ascending: false }).limit(200).returns<SupportThread[]>();
  const ids = [...new Set((threads ?? []).map((t) => t.user_id))];
  const { data: people } = ids.length
    ? await ctx.db.from("profiles").select("id, username").in("id", ids).returns<{ id: string; username: string | null }[]>()
    : { data: [] };
  const name = new Map((people ?? []).map((p) => [p.id, p.username ?? "Member"]));
  return (
    <section aria-labelledby="support-list" className="mt-6">
      <h2 id="support-list" className="sr-only">
        Support conversations
      </h2>
      {(threads ?? []).length === 0 ? (
        <p className="rounded-lg border border-line bg-panel p-4 text-sm text-mute">No support conversations yet.</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-panel" data-admin-support>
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
                  <span className="line-clamp-2 text-sm text-mute">{t.summary}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
