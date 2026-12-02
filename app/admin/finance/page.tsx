import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { requireAdmin } from "@/lib/admin";
import { USD_TO_EUR } from "@/lib/chatbot/cost";
import { financeFor, financeMonth, monthLabel } from "@/lib/finance";
import { formatCents } from "@/lib/invoice/pdf";

export const metadata: Metadata = { title: "Finance" };
export const dynamic = "force-dynamic";

const eur = (n: number) => new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
const usd = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(n);

/** Admin → Finance: one month's revenue (from the invoices) and API costs, with a CSV. */
export default async function AdminFinancePage({ searchParams }: { searchParams: { month?: string } }) {
  const ctx = await requireAdmin();
  if (!ctx) notFound();
  const month = financeMonth(searchParams.month);
  const f = await financeFor(ctx.db, month);
  const label = monthLabel(month);
  const max = financeMonth(null);

  return (
    <main className="container max-w-3xl py-8 sm:py-12">
      <Link href="/admin" className="text-sm text-mute hover:text-chalk">
        ← Admin
      </Link>
      <h1 className="mt-4 font-wide text-3xl font-extrabold tracking-tight">Finance</h1>
      <p className="mt-1 text-sm text-mute">Revenue and costs for one month. Dates are Estonian time, as on the invoices.</p>

      <form method="get" className="mt-6 flex flex-wrap items-end gap-3" aria-label="Choose a month">
        <div>
          <label htmlFor="finance-month" className="mb-1.5 block text-sm font-semibold">
            Month
          </label>
          <Input id="finance-month" name="month" type="month" defaultValue={month} max={max} min="2020-01" className="w-48" />
        </div>
        <Button type="submit" variant="secondary">
          Show
        </Button>
        <a
          href={`/api/admin/finance?month=${month}`}
          download
          className="inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4 hover:text-signal"
        >
          Download CSV
        </a>
      </form>

      <section aria-labelledby="finance-summary" className="mt-8" data-finance-summary>
        <h2 id="finance-summary" className="text-lg font-bold">
          {label}
        </h2>
        <dl className="mt-3 grid gap-3 sm:grid-cols-3">
          <div className="rounded-lg border border-line p-4">
            <dt className="text-sm text-mute">Revenue without VAT</dt>
            <dd className="mt-1 text-2xl font-bold tabular" data-finance="revenue">
              {formatCents(f.revenueTotal.netCents)}
            </dd>
          </div>
          <div className="rounded-lg border border-line p-4">
            <dt className="text-sm text-mute">Costs</dt>
            <dd className="mt-1 text-2xl font-bold tabular" data-finance="costs">
              {eur(f.costTotalEur)}
            </dd>
          </div>
          <div className="rounded-lg border border-line p-4">
            <dt className="text-sm text-mute">Revenue minus costs</dt>
            <dd className="mt-1 text-2xl font-bold tabular" data-finance="result">
              {eur(f.resultEur)}
            </dd>
          </div>
        </dl>
      </section>

      <section aria-labelledby="finance-revenue" className="mt-8">
        <h2 id="finance-revenue" className="text-lg font-bold">
          Revenue
        </h2>
        <p className="mt-1 text-sm text-mute">
          From the{" "}
          <Link href={`/admin/invoices?from=${month}-01`} className="underline underline-offset-4 hover:text-signal">
            invoices
          </Link>{" "}
          issued this month. Credit notes (refunds) are subtracted.
        </p>
        {/* Scrolls sideways on narrow screens, so it can take keyboard focus. */}
        <div role="region" aria-label="Revenue table" tabIndex={0} className="mt-3 overflow-x-auto rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal">
          <table className="w-full min-w-[34rem] text-left text-sm">
            <thead className="text-mute">
              <tr>
                <th scope="col" className="py-2 pr-4 font-semibold">Item</th>
                <th scope="col" className="py-2 pr-4 text-right font-semibold">Invoices</th>
                <th scope="col" className="py-2 pr-4 text-right font-semibold">Net</th>
                <th scope="col" className="py-2 pr-4 text-right font-semibold">VAT</th>
                <th scope="col" className="py-2 text-right font-semibold">Total</th>
              </tr>
            </thead>
            <tbody>
              {f.revenue.map((l) => (
                <tr key={l.key} className="border-t border-line" data-finance-revenue={l.key}>
                  <th scope="row" className="py-2 pr-4 font-normal">{l.label}</th>
                  <td className="py-2 pr-4 text-right tabular">
                    {l.invoices}
                    {l.creditNotes ? <span className="block text-xs text-mute">{l.creditNotes} refunded</span> : null}
                  </td>
                  <td className="py-2 pr-4 text-right tabular">{formatCents(l.netCents)}</td>
                  <td className="py-2 pr-4 text-right tabular">{formatCents(l.vatCents)}</td>
                  <td className="py-2 text-right tabular">{formatCents(l.totalCents)}</td>
                </tr>
              ))}
              <tr className="border-t border-line font-semibold">
                <th scope="row" className="py-2 pr-4">Total</th>
                <td className="py-2 pr-4" />
                <td className="py-2 pr-4 text-right tabular">{formatCents(f.revenueTotal.netCents)}</td>
                <td className="py-2 pr-4 text-right tabular">{formatCents(f.revenueTotal.vatCents)}</td>
                <td className="py-2 text-right tabular">{formatCents(f.revenueTotal.totalCents)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="finance-costs" className="mt-8">
        <h2 id="finance-costs" className="text-lg font-bold">
          Costs
        </h2>
        <p className="mt-1 text-sm text-mute">
          API costs Biddr records itself, estimated from usage. Dollar amounts are converted at {USD_TO_EUR} € per $. The provider&apos;s bill is the exact
          figure. Stripe fees and other costs aren&apos;t included.
        </p>
        <div role="region" aria-label="Costs table" tabIndex={0} className="mt-3 overflow-x-auto rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal">
          <table className="w-full min-w-[34rem] text-left text-sm">
            <thead className="text-mute">
              <tr>
                <th scope="col" className="py-2 pr-4 font-semibold">Item</th>
                <th scope="col" className="py-2 pr-4 text-right font-semibold">Calls</th>
                <th scope="col" className="py-2 pr-4 text-right font-semibold">Recorded</th>
                <th scope="col" className="py-2 text-right font-semibold">In euros</th>
              </tr>
            </thead>
            <tbody>
              {f.costs.map((c) => (
                <tr key={c.key} className="border-t border-line" data-finance-cost={c.key}>
                  <th scope="row" className="py-2 pr-4 font-normal">{c.label}</th>
                  <td className="py-2 pr-4 text-right tabular">{c.count}</td>
                  <td className="py-2 pr-4 text-right tabular">{c.currency === "USD" ? usd(c.amount) : eur(c.amount)}</td>
                  <td className="py-2 text-right tabular">{eur(c.eur)}</td>
                </tr>
              ))}
              <tr className="border-t border-line font-semibold">
                <th scope="row" className="py-2 pr-4">Total</th>
                <td className="py-2 pr-4" />
                <td className="py-2 pr-4" />
                <td className="py-2 text-right tabular">{eur(f.costTotalEur)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
