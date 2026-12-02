import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { requireAdmin } from "@/lib/admin";
import { USD_TO_EUR } from "@/lib/chatbot/cost";
import { currentMonth, financeFor, financePeriod, FIRST_MONTH, MAX_MONTHS, monthLabel, periodLabel } from "@/lib/finance";
import { formatCents } from "@/lib/invoice/pdf";

export const metadata: Metadata = { title: "Finance" };
export const dynamic = "force-dynamic";

const eur = (n: number) => new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
const usd = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(n);
const linkClass = "underline underline-offset-4 hover:text-signal";
// Tables scroll sideways on narrow screens, so each one can take keyboard focus.
const scrollRegion = "mt-3 overflow-x-auto rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal";

/** Admin → Finance: revenue (from the invoices) and costs (APIs and Stripe) for a period of months, with a CSV. */
export default async function AdminFinancePage({ searchParams }: { searchParams: { from?: string; to?: string; month?: string } }) {
  const ctx = await requireAdmin();
  if (!ctx) notFound();
  const period = financePeriod(searchParams);
  const r = await financeFor(ctx.db, period);
  const max = currentMonth();
  const csvHref = `/api/admin/finance?from=${period.from}&to=${period.to}`;
  const several = r.months.length > 1;

  return (
    <main className="container max-w-3xl py-8 sm:py-12">
      <Link href="/admin" className="text-sm text-mute hover:text-chalk">
        ← Admin
      </Link>
      <h1 className="mt-4 font-wide text-3xl font-extrabold tracking-tight">Finance</h1>
      <p className="mt-1 text-sm text-mute">
        Revenue and costs for one month or a longer period (up to {MAX_MONTHS} months). Dates are Estonian time, as on the invoices.
      </p>

      <form method="get" className="mt-6 flex flex-wrap items-end gap-3" aria-label="Choose a period">
        <div>
          <label htmlFor="finance-from" className="mb-1.5 block text-sm font-semibold">
            From
          </label>
          <Input id="finance-from" name="from" type="month" defaultValue={period.from} max={max} min={FIRST_MONTH} className="w-44" />
        </div>
        <div>
          <label htmlFor="finance-to" className="mb-1.5 block text-sm font-semibold">
            To
          </label>
          <Input id="finance-to" name="to" type="month" defaultValue={period.to} max={max} min={FIRST_MONTH} className="w-44" />
        </div>
        <Button type="submit" variant="secondary">
          Show
        </Button>
        <a href={csvHref} download className="inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4 hover:text-signal">
          Download CSV
        </a>
      </form>

      {r.stripeError ? (
        <p role="alert" className="mt-6 rounded-lg border border-status-danger/60 p-3 text-sm" data-finance-stripe-error>
          {r.stripeError}
        </p>
      ) : null}
      {r.stripeOtherCurrencies.length ? (
        <p className="mt-6 rounded-lg border border-line p-3 text-sm">
          Stripe fees in {r.stripeOtherCurrencies.join(", ")} aren&apos;t included: only euros are added up here. See the Stripe dashboard.
        </p>
      ) : null}

      <section aria-labelledby="finance-summary" className="mt-8" data-finance-summary>
        <h2 id="finance-summary" className="text-lg font-bold">
          {periodLabel(period)}
        </h2>
        <dl className="mt-3 grid gap-3 sm:grid-cols-3">
          <div className="rounded-lg border border-line p-4">
            <dt className="text-sm text-mute">Revenue without VAT</dt>
            <dd className="mt-1 text-2xl font-bold tabular" data-finance="revenue">
              {formatCents(r.revenueTotal.netCents)}
            </dd>
          </div>
          <div className="rounded-lg border border-line p-4">
            <dt className="text-sm text-mute">Costs</dt>
            <dd className="mt-1 text-2xl font-bold tabular" data-finance="costs">
              {eur(r.costTotalEur)}
            </dd>
          </div>
          <div className="rounded-lg border border-line p-4">
            <dt className="text-sm text-mute">Revenue minus costs</dt>
            <dd className="mt-1 text-2xl font-bold tabular" data-finance="result">
              {eur(r.resultEur)}
            </dd>
          </div>
        </dl>
      </section>

      {several ? (
        <section aria-labelledby="finance-months" className="mt-8">
          <h2 id="finance-months" className="text-lg font-bold">
            By month
          </h2>
          <div role="region" aria-label="By month table" tabIndex={0} className={scrollRegion}>
            <table className="w-full min-w-[30rem] text-left text-sm">
              <thead className="text-mute">
                <tr>
                  <th scope="col" className="py-2 pr-4 font-semibold">Month</th>
                  <th scope="col" className="py-2 pr-4 text-right font-semibold">Revenue without VAT</th>
                  <th scope="col" className="py-2 pr-4 text-right font-semibold">Costs</th>
                  <th scope="col" className="py-2 text-right font-semibold">Revenue minus costs</th>
                </tr>
              </thead>
              <tbody>
                {r.months.map((m) => (
                  <tr key={m.month} className="border-t border-line" data-finance-month={m.month}>
                    <th scope="row" className="py-2 pr-4 font-normal">
                      <Link href={`/admin/finance?from=${m.month}&to=${m.month}`} className={linkClass}>
                        {monthLabel(m.month)}
                      </Link>
                    </th>
                    <td className="py-2 pr-4 text-right tabular">{formatCents(m.revenueTotal.netCents)}</td>
                    <td className="py-2 pr-4 text-right tabular">{eur(m.costTotalEur)}</td>
                    <td className="py-2 text-right tabular">{eur(m.resultEur)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <section aria-labelledby="finance-revenue" className="mt-8">
        <h2 id="finance-revenue" className="text-lg font-bold">
          Revenue
        </h2>
        <p className="mt-1 text-sm text-mute">
          From the{" "}
          <Link href={`/admin/invoices?from=${period.from}-01`} className={linkClass}>
            invoices
          </Link>{" "}
          issued in the period. Credit notes (refunds) are subtracted.
        </p>
        <div role="region" aria-label="Revenue table" tabIndex={0} className={scrollRegion}>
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
              {r.revenue.map((l) => (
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
                <td className="py-2 pr-4 text-right tabular">{formatCents(r.revenueTotal.netCents)}</td>
                <td className="py-2 pr-4 text-right tabular">{formatCents(r.revenueTotal.vatCents)}</td>
                <td className="py-2 text-right tabular">{formatCents(r.revenueTotal.totalCents)}</td>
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
          Stripe&apos;s fees are read from Stripe and are exact (in test mode, they&apos;re test fees). API costs are estimated by Biddr from usage; dollar
          amounts are converted at {USD_TO_EUR} € per $, and the provider&apos;s bill is the exact figure. Other costs aren&apos;t included.
        </p>
        <div role="region" aria-label="Costs table" tabIndex={0} className={scrollRegion}>
          <table className="w-full min-w-[34rem] text-left text-sm">
            <thead className="text-mute">
              <tr>
                <th scope="col" className="py-2 pr-4 font-semibold">Item</th>
                <th scope="col" className="py-2 pr-4 text-right font-semibold">Count</th>
                <th scope="col" className="py-2 pr-4 text-right font-semibold">Recorded</th>
                <th scope="col" className="py-2 text-right font-semibold">In euros</th>
              </tr>
            </thead>
            <tbody>
              {r.costs.map((c) => (
                <tr key={c.key} className="border-t border-line" data-finance-cost={c.key}>
                  <th scope="row" className="py-2 pr-4 font-normal">{c.label}</th>
                  <td className="py-2 pr-4 text-right tabular">{c.count}</td>
                  <td className="py-2 pr-4 text-right tabular">
                    {c.key.startsWith("stripe_") && r.stripeError ? "Not loaded" : c.currency === "USD" ? usd(c.amount) : eur(c.amount)}
                  </td>
                  <td className="py-2 text-right tabular">{eur(c.eur)}</td>
                </tr>
              ))}
              <tr className="border-t border-line font-semibold">
                <th scope="row" className="py-2 pr-4">Total</th>
                <td className="py-2 pr-4" />
                <td className="py-2 pr-4" />
                <td className="py-2 text-right tabular">{eur(r.costTotalEur)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
