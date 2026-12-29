import type { Metadata } from "next";
import { AdminPageHeading } from "@/components/admin/page-heading";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/admin";
import { getAdminUsage } from "@/lib/admin-usage";
import { chatSettings } from "@/lib/chatbot/server";
import { formatEur } from "@/lib/format";
import { formatUsd } from "@/lib/listing-checks/costs";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Usage and costs" };
export const dynamic = "force-dynamic";

const eur2 = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** What the AI features cost (DECISIONS.md points 16 and 19). Estimates; the providers' invoices are the record. */
export default async function AdminUsagePage() {
  const ctx = await requireAdmin();
  if (!ctx) notFound();
  const { assistant, checks } = await getAdminUsage(ctx.db);
  const { model } = chatSettings();
  const share = Math.min(1, assistant.budget > 0 ? assistant.cost / assistant.budget : 0);

  return (
    <main className="container max-w-4xl py-8 sm:py-8 sm:py-10">
      <AdminPageHeading title="Usage and costs">Estimates from list prices. The providers&apos; invoices are the record.</AdminPageHeading>

      <section aria-labelledby="assistant-heading" className="mt-8 rounded-lg border border-line bg-panel p-4 sm:p-5">
        <h2 id="assistant-heading" className="text-lg font-bold">
          Support assistant, this month
        </h2>
        <dl className="mt-3 grid gap-3 sm:grid-cols-3">
          <div>
            <dt className="text-sm text-mute">Conversations</dt>
            <dd className="text-2xl font-bold tabular">{assistant.chats}</dd>
          </div>
          <div>
            <dt className="text-sm text-mute">Handed over to the team</dt>
            <dd className="text-2xl font-bold tabular">{assistant.handovers}</dd>
          </div>
          <div>
            <dt className="text-sm text-mute">Estimated cost</dt>
            <dd className="text-2xl font-bold tabular">{eur2.format(assistant.cost)}</dd>
          </div>
        </dl>
        <p className="mt-4 text-sm">
          Monthly budget {formatEur(assistant.budget)}
          {assistant.cost >= assistant.budget ? ": used up, the assistant is off until next month." : "."} Model: {model}.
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
      </section>

      <section aria-labelledby="checks-heading" className="mt-6 rounded-lg border border-line bg-panel p-4 sm:p-5">
        <h2 id="checks-heading" className="text-lg font-bold">
          Fake-listing checks, last 30 days
        </h2>
        <dl className="mt-3 grid gap-3 sm:grid-cols-2">
          <div>
            <dt className="text-sm text-mute">Listings checked</dt>
            <dd className="text-2xl font-bold tabular">{checks.listings}</dd>
          </div>
          <div>
            <dt className="text-sm text-mute">Estimated API cost</dt>
            <dd className="text-2xl font-bold tabular">{formatUsd(checks.costUsd)}</dd>
          </div>
        </dl>
        <p className="mt-4 text-sm text-mute">The cost of each listing&apos;s checks is also on that auction&apos;s page, under Checks.</p>
      </section>
    </main>
  );
}
