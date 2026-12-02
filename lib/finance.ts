import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { USD_TO_EUR } from "@/lib/chatbot/cost";
import { INVOICE_TZ, invoicesIn } from "@/lib/invoice/list";
import type { InvoiceRow } from "@/lib/invoice/issue";
import { addDays, fromZonedInputs } from "@/lib/zoned-time";

/**
 * Admin → Finance: one month's revenue and costs (Estonian time, as on the invoices).
 *
 * Revenue comes from the invoices: buyer's premiums and premium seats, with credit notes
 * (refunds) subtracted. Costs are the API costs Biddr records itself: the fake-listing
 * checks (Anthropic and Google Vision, recorded in USD and converted at a fixed rate) and
 * the support assistant (EUR). Stripe fees and other costs aren't recorded here.
 */

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** The month from ?month=YYYY-MM; the current month (Estonian time) by default, never a future one. */
export function financeMonth(param?: string | null): string {
  const current = new Intl.DateTimeFormat("en-CA", { timeZone: INVOICE_TZ }).format(new Date()).slice(0, 7);
  if (!param || !MONTH_RE.test(param) || param > current || param < "2020-01") return current;
  return param;
}

export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y!, m! - 1, 1)));
}

function monthBounds(month: string): { from: string; to: string; start: string; end: string } {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y!, m!, 0)).getUTCDate();
  const from = `${month}-01`;
  const to = `${month}-${String(last).padStart(2, "0")}`;
  return { from, to, start: fromZonedInputs(from, "00:00", INVOICE_TZ)!, end: fromZonedInputs(addDays(to, 1), "00:00", INVOICE_TZ)! };
}

export interface RevenueLine {
  key: "buyers_premium" | "premium_seat";
  label: string;
  invoices: number;
  creditNotes: number;
  netCents: number;
  vatCents: number;
  totalCents: number;
}

export interface CostLine {
  key: "listing_checks_anthropic" | "listing_checks_vision" | "support_assistant";
  label: string;
  /** How many API calls or answers. */
  count: number;
  /** As recorded (USD for the listing checks, EUR for the assistant). */
  amount: number;
  currency: "USD" | "EUR";
  eur: number;
}

export interface FinanceMonth {
  month: string;
  revenue: RevenueLine[];
  revenueTotal: { netCents: number; vatCents: number; totalCents: number };
  costs: CostLine[];
  costTotalEur: number;
  /** Revenue without VAT minus the recorded costs. */
  resultEur: number;
}

const productOf = (r: InvoiceRow): RevenueLine["key"] => ((r.details as { product?: string }).product === "premium_seat" ? "premium_seat" : "buyers_premium");

export async function financeFor(db: SupabaseClient, month: string): Promise<FinanceMonth> {
  const b = monthBounds(month);
  const [invoices, { data: checkCosts }, { data: chatCosts }] = await Promise.all([
    invoicesIn(db, { from: b.from, to: b.to }),
    db
      .from("listing_check_costs")
      .select("provider, cost_usd")
      .gte("created_at", b.start)
      .lt("created_at", b.end)
      .limit(100_000)
      .returns<{ provider: "anthropic" | "google_vision"; cost_usd: number }[]>(),
    db
      .from("support_chat_messages")
      .select("cost_eur")
      .eq("role", "assistant")
      .gt("cost_eur", 0)
      .gte("created_at", b.start)
      .lt("created_at", b.end)
      .limit(100_000)
      .returns<{ cost_eur: number }[]>(),
  ]);

  const revenue: RevenueLine[] = [
    { key: "buyers_premium", label: "Buyer's premiums", invoices: 0, creditNotes: 0, netCents: 0, vatCents: 0, totalCents: 0 },
    { key: "premium_seat", label: "Premium seats", invoices: 0, creditNotes: 0, netCents: 0, vatCents: 0, totalCents: 0 },
  ];
  for (const r of invoices) {
    const line = revenue.find((l) => l.key === productOf(r))!;
    if (r.kind === "credit_note") line.creditNotes += 1;
    else line.invoices += 1;
    line.netCents += r.net_cents;
    line.vatCents += r.vat_cents;
    line.totalCents += r.total_cents;
  }
  const revenueTotal = revenue.reduce(
    (t, l) => ({ netCents: t.netCents + l.netCents, vatCents: t.vatCents + l.vatCents, totalCents: t.totalCents + l.totalCents }),
    { netCents: 0, vatCents: 0, totalCents: 0 },
  );

  const usd = (provider: string) => (checkCosts ?? []).filter((c) => c.provider === provider);
  const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
  const anthropic = usd("anthropic");
  const vision = usd("google_vision");
  const anthropicUsd = sum(anthropic.map((c) => Number(c.cost_usd)));
  const visionUsd = sum(vision.map((c) => Number(c.cost_usd)));
  const chatEur = sum((chatCosts ?? []).map((c) => Number(c.cost_eur)));
  const costs: CostLine[] = [
    { key: "listing_checks_anthropic", label: "Fake-listing checks: Claude (Anthropic)", count: anthropic.length, amount: anthropicUsd, currency: "USD", eur: anthropicUsd * USD_TO_EUR },
    { key: "listing_checks_vision", label: "Fake-listing checks: photo search (Google Vision)", count: vision.length, amount: visionUsd, currency: "USD", eur: visionUsd * USD_TO_EUR },
    { key: "support_assistant", label: "Support assistant (Anthropic)", count: (chatCosts ?? []).length, amount: chatEur, currency: "EUR", eur: chatEur },
  ];
  const costTotalEur = sum(costs.map((c) => c.eur));
  return { month, revenue, revenueTotal, costs, costTotalEur, resultEur: revenueTotal.netCents / 100 - costTotalEur };
}

const csvCell = (v: string) => (/[",\n;]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const two = (n: number) => n.toFixed(2);
const four = (n: number) => n.toFixed(4);

/** CSV: one row per revenue and cost line, then the totals. Amounts with a dot. */
export function financeCsv(f: FinanceMonth): string {
  const header = ["Month", "Section", "Item", "Count", "Net (EUR)", "VAT (EUR)", "Total (EUR)", "Recorded amount", "Recorded currency"];
  const rows: string[][] = [
    ...f.revenue.map((l) => [
      f.month,
      "Revenue",
      l.label,
      `${l.invoices} invoices, ${l.creditNotes} credit notes`,
      two(l.netCents / 100),
      two(l.vatCents / 100),
      two(l.totalCents / 100),
      two(l.totalCents / 100),
      "EUR",
    ]),
    [f.month, "Revenue", "Total revenue", "", two(f.revenueTotal.netCents / 100), two(f.revenueTotal.vatCents / 100), two(f.revenueTotal.totalCents / 100), "", ""],
    ...f.costs.map((c) => [f.month, "Cost", c.label, String(c.count), four(c.eur), "", four(c.eur), four(c.amount), c.currency]),
    [f.month, "Cost", "Total costs", "", four(f.costTotalEur), "", four(f.costTotalEur), "", ""],
    [f.month, "Result", "Revenue without VAT minus costs", "", two(f.resultEur), "", "", "", ""],
  ];
  return [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
