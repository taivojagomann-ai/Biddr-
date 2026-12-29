import type { Metadata } from "next";
import { stillRunningFilter } from "@/lib/auction-end";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { LocalDateTime } from "@/components/local-date-time";
import { buttonVariants } from "@/components/ui/button";
import { requireAdmin } from "@/lib/admin";
import { recentActivity } from "@/lib/admin-activity";
import { getAdminCounts, type ActionCount } from "@/lib/admin-counts";
import { getAdminUsage } from "@/lib/admin-usage";
import { INVOICE_TZ } from "@/lib/invoice/list";
import { formatEur } from "@/lib/format";
import { formatUsd } from "@/lib/listing-checks/costs";
import { fromZonedInputs } from "@/lib/zoned-time";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Dashboard" };
export const dynamic = "force-dynamic";

const eur2 = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "2 h ago", "35 min ago", "3 days ago". */
function ago(iso: string | null): string | null {
  if (!iso) return null;
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (mins < 60) return `${Math.max(1, mins)} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

type Row = { key: string; count: number; oldest: string | null; text: (n: number) => string; action: string; href: string };

const ROWS: Omit<Row, "count" | "oldest">[] = [
  { key: "review", text: (n) => `${n} ${n === 1 ? "listing" : "listings"} waiting for review`, action: "Review", href: "/admin/auctions?tab=review" },
  { key: "checks", text: (n) => `${n} ${n === 1 ? "listing needs" : "listings need"} a fake-listing check`, action: "Check", href: "/admin/auctions?tab=checks" },
  { key: "withdrawals", text: (n) => `${n} withdrawal ${n === 1 ? "request" : "requests"} from sellers of live auctions`, action: "Open", href: "/admin/auctions?tab=live&requests=1" },
  { key: "listingReports", text: (n) => `${n} open ${n === 1 ? "report" : "reports"} about a listing`, action: "Open", href: "/admin/listing-reports" },
  { key: "business", text: (n) => `${n} business ${n === 1 ? "profile" : "profiles"} to check`, action: "Check", href: "/admin/users#business" },
  { key: "support", text: (n) => `${n} support ${n === 1 ? "chat" : "chats"} handed over to the team`, action: "Reply", href: "/admin/messages?tab=support" },
  { key: "cancellations", text: (n) => `${n} cancellation ${n === 1 ? "case needs" : "cases need"} a decision`, action: "Open", href: "/admin/cancellations" },
];

export default async function AdminDashboardPage(props: { searchParams: Promise<Record<string, string | undefined>> }) {
  const searchParams = await props.searchParams;
  // The auction lists used to be the tabs of this page: old links keep working.
  if (searchParams.tab || searchParams.requests || searchParams.post) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(searchParams)) if (typeof v === "string") params.set(k, v);
    redirect(`/admin/auctions?${params.toString()}`);
  }
  const ctx = await requireAdmin();
  if (!ctx) notFound();

  const now = new Date();
  const tallinnMonth = new Intl.DateTimeFormat("en-CA", { timeZone: INVOICE_TZ }).format(now).slice(0, 7);
  const monthStart = fromZonedInputs(`${tallinnMonth}-01`, "00:00", INVOICE_TZ) ?? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const endOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();

  const [counts, usage, activity, live, endingToday, paid, newUsers, authPending] = await Promise.all([
    getAdminCounts(ctx.db),
    getAdminUsage(ctx.db),
    recentActivity(ctx.db, 10),
    ctx.db.from("auctions").select("id", { count: "exact", head: true }).eq("status", "live").or(stillRunningFilter(new Date().toISOString())),
    ctx.db.from("auctions").select("id", { count: "exact", head: true }).eq("status", "live").or(stillRunningFilter(new Date().toISOString())).lte("ends_at", endOfDay),
    ctx.db.from("buyer_payments").select("premium_amount").eq("status", "paid").gte("paid_at", monthStart).limit(5000).returns<{ premium_amount: number }[]>(),
    ctx.db.from("profiles").select("id", { count: "exact", head: true }).gte("created_at", new Date(Date.now() - 7 * 86_400_000).toISOString()),
    ctx.db.from("buyer_payments").select("id", { count: "exact", head: true }).eq("status", "action_required"),
  ]);
  const fees = (paid.data ?? []).reduce((sum, r) => sum + r.premium_amount, 0);
  const rows = ROWS.map((r) => ({ ...r, ...(counts[r.key as keyof typeof counts] as ActionCount) })).filter((r) => r.count > 0);
  const waitingForBank = authPending.count ?? 0;
  const { assistant, checks } = usage;
  const share = Math.min(1, assistant.budget > 0 ? assistant.cost / assistant.budget : 0);

  return (
    <main className="container max-w-5xl py-8 sm:py-10">
      <h1 className="font-wide text-3xl font-extrabold tracking-tight">Dashboard</h1>

      <section aria-labelledby="attention-heading" className="mt-8">
        <h2 id="attention-heading" className="text-lg font-bold">
          Needs your attention
        </h2>
        {rows.length === 0 ? (
          <p data-all-clear className="mt-3 rounded-lg border border-line bg-panel p-4 text-sm">
            All clear. Nothing waiting for you.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-line overflow-hidden rounded-lg border border-line bg-panel">
            {rows.map((r) => (
              <li key={r.key} data-attention={r.key} className="flex flex-wrap items-center justify-between gap-3 p-3 sm:px-4">
                <p className="min-w-0 text-sm">
                  <span className="font-semibold">{r.text(r.count)}</span>
                  {ago(r.oldest) ? <span className="text-mute"> · oldest {ago(r.oldest)}</span> : null}
                </p>
                <Link href={r.href} className={buttonVariants({ size: "sm" })}>
                  {r.action}
                  <span className="sr-only">: {r.text(r.count)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {waitingForBank > 0 ? (
          <p data-info="bank-authentication" className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line p-3 text-sm sm:px-4">
            <span>
              <span className="font-semibold">
                {waitingForBank} {waitingForBank === 1 ? "payment is" : "payments are"} waiting for the buyer&apos;s bank authentication
              </span>
              <span className="text-mute"> · for information</span>
            </span>
            <Link href="/admin/payments?status=action_required" className={buttonVariants({ size: "sm", variant: "outline" })}>
              View<span className="sr-only"> payments waiting for the buyer</span>
            </Link>
          </p>
        ) : null}
      </section>

      <section aria-labelledby="glance-heading" className="mt-10">
        <h2 id="glance-heading" className="text-lg font-bold">
          Today at a glance
        </h2>
        <dl className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ["Live auctions", String(live.count ?? 0), "glance-live"],
            ["Ending today", String(endingToday.count ?? 0), "glance-ending"],
            ["Buyer fees this month", eur2.format(fees), "glance-fees"],
            ["New users this week", String(newUsers.count ?? 0), "glance-users"],
          ].map(([label, value, key]) => (
            <div key={key} className="rounded-lg border border-line bg-panel p-4">
              <dt className="text-sm text-mute">{label}</dt>
              <dd data-glance={key} className="mt-1 text-2xl font-bold tabular">
                {value}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="ai-heading" className="mt-10">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="ai-heading" className="text-lg font-bold">
            AI usage this month
          </h2>
          <Link href="/admin/usage" className="text-sm font-semibold underline underline-offset-4 hover:text-signal">
            Usage and costs
          </Link>
        </div>
        <div className="mt-3 rounded-lg border border-line bg-panel p-4">
          <p id="assistant" data-assistant-stats className="text-sm">
            Support assistant: {assistant.chats} {assistant.chats === 1 ? "conversation" : "conversations"}, {assistant.handovers}{" "}
            {assistant.handovers === 1 ? "handover" : "handovers"} to the team, estimated cost {eur2.format(assistant.cost)} of the{" "}
            {formatEur(assistant.budget)} monthly budget
            {assistant.cost >= assistant.budget ? " (budget used up: the assistant is off until next month)" : ""}.
          </p>
          <div
            role="progressbar"
            aria-label="Assistant budget used this month"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(share * 100)}
            className="mt-2 h-2 overflow-hidden rounded-full bg-line"
          >
            <div className={cn("h-full rounded-full", share >= 1 ? "bg-status-danger" : "bg-signal")} style={{ width: `${Math.round(share * 100)}%` }} />
          </div>
          <p data-check-stats className="mt-4 text-sm">
            Fake-listing checks, last 30 days: {checks.listings} {checks.listings === 1 ? "listing" : "listings"}, estimated API cost{" "}
            {formatUsd(checks.costUsd)}.
          </p>
        </div>
      </section>

      <section aria-labelledby="activity-heading" className="mt-10">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="activity-heading" className="text-lg font-bold">
            Recent activity
          </h2>
          <Link href="/admin/activity" className="text-sm font-semibold underline underline-offset-4 hover:text-signal">
            Activity log
          </Link>
        </div>
        {activity.length === 0 ? (
          <p className="mt-3 text-sm text-mute">Nothing has happened yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-line overflow-hidden rounded-lg border border-line bg-panel">
            {activity.map((a) => (
              <li key={a.id} className="grid gap-1 p-3 text-sm sm:grid-cols-[11rem_minmax(0,1fr)_8rem] sm:gap-4 sm:px-4">
                <LocalDateTime iso={a.at} className="text-xs text-mute sm:pt-0.5" />
                <span className="min-w-0">
                  {a.href ? (
                    <Link href={a.href} className="underline underline-offset-4 hover:text-signal">
                      {a.what}
                    </Link>
                  ) : (
                    a.what
                  )}
                </span>
                <span className="text-xs text-mute sm:text-right sm:pt-0.5">{a.by}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
