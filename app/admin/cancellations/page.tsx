import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LocalDateTime } from "@/components/local-date-time";
import { requireAdmin } from "@/lib/admin";
import { EXCEPTION_LABELS, REASON_LABELS, type CancellationCase, type ExceptionKind } from "@/lib/cancellation";
import { formatEur } from "@/lib/format";
import { CaseActions, OpenCaseForm, VatForm } from "./cancellation-admin";

export const metadata: Metadata = { title: "Cancellations" };
export const dynamic = "force-dynamic";

type Row = CancellationCase & {
  auction: { title: string; status: string } | null;
  seller: { username: string | null; full_name: string | null } | null;
  exception: { kind: ExceptionKind; note: string } | null;
};
type Ev = { case_id: string; kind: string; created_at: string; details: Record<string, unknown> };

const STATUS: Record<string, string> = { draft: "Draft (not sent)", invoiced: "Invoiced", paid: "Paid", waived: "No fee payable", cancelled: "Removed" };
const FILTERS = [
  { key: "open", label: "Open", statuses: ["draft", "invoiced"] },
  { key: "closed", label: "Closed", statuses: ["paid", "waived", "cancelled"] },
] as const;

/**
 * Seller cancellation fee (Terms and Conditions section 5.6, DECISIONS.md point 23): drafts opened when
 * a live auction is withdrawn or by hand, invoices, payments and exceptions. Nothing is charged to a card.
 */
export default async function AdminCancellationsPage({ searchParams }: { searchParams: { tab?: string } }) {
  const ctx = await requireAdmin();
  if (!ctx) notFound();
  const filter = FILTERS.find((f) => f.key === searchParams.tab) ?? FILTERS[0];
  const [{ data: rows }, { data: settings }] = await Promise.all([
    ctx.db
      .from("cancellation_cases")
      .select("*")
      .in("status", [...filter.statuses])
      .order("created_at", { ascending: false })
      .limit(200)
      .returns<CancellationCase[]>(),
    ctx.db.from("site_settings").select("key, value").in("key", ["cancellation_fee_vat_mode", "cancellation_fee_vat_percent"]).returns<{ key: string; value: unknown }[]>(),
  ]);
  const cases = rows ?? [];
  const sellerIds = Array.from(new Set(cases.map((c) => c.seller_id)));
  const auctionIds = cases.map((c) => c.auction_id);
  const caseIds = cases.map((c) => c.id);
  const [{ data: sellers }, { data: auctions }, { data: exceptions }, { data: events }] = await Promise.all([
    sellerIds.length ? ctx.db.from("profiles").select("id, username, full_name").in("id", sellerIds).returns<{ id: string; username: string | null; full_name: string | null }[]>() : { data: [] },
    auctionIds.length ? ctx.db.from("auctions").select("id, title, status").in("id", auctionIds).returns<{ id: string; title: string; status: string }[]>() : { data: [] },
    caseIds.length ? ctx.db.from("cancellation_exceptions").select("case_id, kind, note").in("case_id", caseIds).returns<{ case_id: string; kind: ExceptionKind; note: string }[]>() : { data: [] },
    caseIds.length ? ctx.db.from("cancellation_events").select("case_id, kind, created_at, details").in("case_id", caseIds).order("created_at", { ascending: true }).returns<Ev[]>() : { data: [] },
  ]);
  const sellerOf = new Map((sellers ?? []).map((s) => [s.id, s]));
  const auctionOf = new Map((auctions ?? []).map((a) => [a.id, a]));
  const exceptionOf = new Map((exceptions ?? []).map((e) => [e.case_id, e]));
  const eventsOf = new Map<string, Ev[]>();
  for (const e of events ?? []) eventsOf.set(e.case_id, [...(eventsOf.get(e.case_id) ?? []), e]);
  const vat = new Map((settings ?? []).map((s) => [s.key, s.value]));
  const vatMode = vat.get("cancellation_fee_vat_mode") === "fixed" ? "fixed" : "car_country";
  const vatPercent = Number(vat.get("cancellation_fee_vat_percent") ?? 24);
  const now = Date.now();

  return (
    <main className="container max-w-5xl py-10">
      <Link href="/admin" className="text-sm underline underline-offset-4">
        Admin
      </Link>
      <h1 className="mt-2 font-wide text-3xl font-extrabold tracking-tight">Cancellations</h1>
      <p className="mt-2 max-w-3xl text-sm text-mute">
        The seller cancellation fee (Terms and Conditions section 5.6): the buyer fee on the final or highest bid, at least €350 (€350 with no bids). Withdrawing a live auction opens a draft here. Issue the invoice, or record why no fee is
        payable. The seller pays by bank transfer within 14 days. When it is overdue, the seller can&apos;t create listings, bid or buy paid features until you mark it paid.
      </p>

      <section aria-labelledby="open-case" className="mt-8 rounded-lg border border-line bg-panel p-4">
        <h2 id="open-case" className="font-bold">
          Open a case by hand
        </h2>
        <OpenCaseForm />
      </section>
      <section aria-labelledby="vat-setting" className="mt-6 rounded-lg border border-line bg-panel p-4">
        <h2 id="vat-setting" className="font-bold">
          VAT on the fee
        </h2>
        <p className="mt-1 text-xs text-mute">The fee amount includes VAT. Check the rate with your accountant.</p>
        <VatForm initial={{ mode: vatMode, percent: Number.isFinite(vatPercent) ? vatPercent : 24 }} />
      </section>

      <nav aria-label="Cases" className="mt-8 flex gap-4 text-sm">
        {FILTERS.map((f) => (
          <Link key={f.key} href={`/admin/cancellations?tab=${f.key}`} aria-current={f.key === filter.key ? "page" : undefined} className={f.key === filter.key ? "font-bold underline underline-offset-4" : "underline underline-offset-4"}>
            {f.label}
          </Link>
        ))}
      </nav>

      {cases.length === 0 ? <p className="mt-4 text-sm text-mute">No cases.</p> : null}
      <ul className="mt-4 space-y-4">
        {cases.map((c) => {
          const a = auctionOf.get(c.auction_id);
          const s = sellerOf.get(c.seller_id);
          const ex = exceptionOf.get(c.id);
          const late = c.status === "invoiced" && c.due_at !== null && Date.parse(c.due_at) < now;
          return (
            <li key={c.id} data-case={c.id} className="rounded-lg border border-line bg-panel p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="font-bold">
                  <Link href={`/admin/auctions/${c.auction_id}`} className="underline underline-offset-4">
                    {a?.title ?? "Auction"}
                  </Link>
                </h3>
                <span className="text-sm font-semibold">{STATUS[c.status] ?? c.status}{late ? " · overdue" : ""}</span>
              </div>
              <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                <div>
                  <dt className="inline text-mute">Seller: </dt>
                  <dd className="inline">{s?.username ?? s?.full_name ?? c.seller_id}</dd>
                </div>
                <div>
                  <dt className="inline text-mute">Reason: </dt>
                  <dd className="inline">{REASON_LABELS[c.reason]}</dd>
                </div>
                <div>
                  <dt className="inline text-mute">Fee: </dt>
                  <dd className="inline font-semibold">{formatEur(c.fee_eur)}</dd>
                  {c.basis_bid_eur ? <span className="text-mute"> (on a bid of {formatEur(c.basis_bid_eur)})</span> : <span className="text-mute"> (no bids)</span>}
                </div>
                {c.due_at ? (
                  <div>
                    <dt className="inline text-mute">Due: </dt>
                    <dd className="inline">
                      <LocalDateTime iso={c.due_at} />
                    </dd>
                  </div>
                ) : null}
                {c.invoice_id ? (
                  <div>
                    <dt className="inline text-mute">Invoice: </dt>
                    <dd className="inline">
                      <a href={`/api/invoices/${c.invoice_id}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center underline underline-offset-4">
                        Open the PDF
                      </a>
                    </dd>
                  </div>
                ) : null}
                {c.paid_at ? (
                  <div>
                    <dt className="inline text-mute">Paid: </dt>
                    <dd className="inline">
                      <LocalDateTime iso={c.paid_at} />
                      {c.payment_reference ? ` · ${c.payment_reference}` : ""}
                    </dd>
                  </div>
                ) : null}
              </dl>
              {c.note ? <p className="mt-2 text-sm">Note: {c.note}</p> : null}
              {ex ? (
                <p className="mt-2 text-sm">
                  Exception: {EXCEPTION_LABELS[ex.kind]}. {ex.note}
                </p>
              ) : null}
              <div className="mt-3">
                <CaseActions caseId={c.id} status={c.status} title={a?.title ?? "this car"} />
              </div>
              <details className="mt-3 text-sm">
                <summary className="min-h-11 cursor-pointer py-2 font-semibold">History</summary>
                <ul className="mt-1 space-y-1 text-mute">
                  {(eventsOf.get(c.id) ?? []).map((e, i) => (
                    <li key={i}>
                      <LocalDateTime iso={e.created_at} /> · {e.kind.replace(/_/g, " ")}
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          );
        })}
      </ul>
    </main>
  );
}
