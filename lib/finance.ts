import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { USD_TO_EUR } from "@/lib/chatbot/cost";
import { INVOICE_TZ } from "@/lib/invoice/list";
import type { InvoiceRow } from "@/lib/invoice/issue";
import { stripe } from "@/lib/stripe";
import { addDays, fromZonedInputs } from "@/lib/zoned-time";

/**
 * Admin → Finance: revenue and costs for a period of whole months (Estonian time, as on
 * the invoices), in total and month by month.
 *
 * Revenue comes from the invoices: buyer's premiums and premium seats, with credit notes
 * (refunds) subtracted. Costs:
 * - the API costs Biddr records itself: the fake-listing checks (Anthropic and Google
 *   Vision, recorded in USD and converted at a fixed rate) and the support assistant (EUR);
 * - Stripe's fees, read from Stripe's balance transactions: card payment fees, fees on
 *   refunds and disputes, and Stripe's own services billed to the balance (Identity checks
 *   and the like). Exact, in the account's currency.
 */

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
export const FIRST_MONTH = "2020-01";
/** The longest period on one page or CSV. */
export const MAX_MONTHS = 36;

export const currentMonth = () => new Intl.DateTimeFormat("en-CA", { timeZone: INVOICE_TZ }).format(new Date()).slice(0, 7);
const monthOf = (iso: string | number | Date) => new Intl.DateTimeFormat("en-CA", { timeZone: INVOICE_TZ }).format(new Date(iso)).slice(0, 7);

function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y!, m! - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m);
  return out;
}

/**
 * The period from ?from=YYYY-MM&to=YYYY-MM (or the older ?month=YYYY-MM). Defaults to the
 * current month; never in the future; at most MAX_MONTHS long (the start moves forward).
 */
export function financePeriod(params: { from?: string | null; to?: string | null; month?: string | null }): { from: string; to: string } {
  const current = currentMonth();
  const valid = (m?: string | null): m is string => Boolean(m && MONTH_RE.test(m) && m >= FIRST_MONTH && m <= current);
  let from = valid(params.from) ? params.from : valid(params.month) ? params.month : null;
  let to = valid(params.to) ? params.to : valid(params.month) ? params.month : null;
  if (!from && !to) from = to = current;
  else if (!from) from = to!;
  else if (!to) to = from;
  if (from! > to!) [from, to] = [to, from];
  if (monthsBetween(from!, to!).length > MAX_MONTHS) from = addMonths(to!, -(MAX_MONTHS - 1));
  return { from: from!, to: to! };
}

export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y!, m! - 1, 1)));
}

export function periodLabel(p: { from: string; to: string }): string {
  return p.from === p.to ? monthLabel(p.from) : `${monthLabel(p.from)} – ${monthLabel(p.to)}`;
}

function periodBounds(p: { from: string; to: string }): { start: string; end: string } {
  const [y, m] = p.to.split("-").map(Number);
  const lastDay = `${p.to}-${String(new Date(Date.UTC(y!, m!, 0)).getUTCDate()).padStart(2, "0")}`;
  return { start: fromZonedInputs(`${p.from}-01`, "00:00", INVOICE_TZ)!, end: fromZonedInputs(addDays(lastDay, 1), "00:00", INVOICE_TZ)! };
}

export type RevenueKey = "buyers_premium" | "premium_seat";
export type CostKey =
  | "listing_checks_anthropic"
  | "listing_checks_vision"
  | "support_assistant"
  | "stripe_payments"
  | "stripe_refunds_disputes"
  | "stripe_services";

export interface RevenueLine {
  key: RevenueKey;
  label: string;
  invoices: number;
  creditNotes: number;
  netCents: number;
  vatCents: number;
  totalCents: number;
}

export interface CostLine {
  key: CostKey;
  label: string;
  /** How many API calls, answers or Stripe transactions. */
  count: number;
  /** As recorded (USD for the listing checks, EUR otherwise). */
  amount: number;
  currency: "USD" | "EUR";
  eur: number;
}

export interface FinanceFigures {
  revenue: RevenueLine[];
  revenueTotal: { netCents: number; vatCents: number; totalCents: number };
  costs: CostLine[];
  costTotalEur: number;
  /** Revenue without VAT minus the costs. */
  resultEur: number;
}

export interface FinanceReport extends FinanceFigures {
  from: string;
  to: string;
  months: (FinanceFigures & { month: string })[];
  /** Set when Stripe's fees couldn't be read: they're left out of the costs. */
  stripeError: string | null;
  /** Stripe amounts in a currency other than EUR, which aren't included. */
  stripeOtherCurrencies: string[];
}

const REVENUE_LABELS: Record<RevenueKey, string> = { buyers_premium: "Buyer's premiums", premium_seat: "Premium seats" };
const COST_LABELS: Record<CostKey, string> = {
  listing_checks_anthropic: "Fake-listing checks: Claude (Anthropic)",
  listing_checks_vision: "Fake-listing checks: photo search (Google Vision)",
  support_assistant: "Support assistant (Anthropic)",
  stripe_payments: "Stripe: card payment fees",
  stripe_refunds_disputes: "Stripe: refunds, disputes and other",
  stripe_services: "Stripe: services (Identity checks and others)",
};
const COST_CURRENCY: Record<CostKey, "USD" | "EUR"> = {
  listing_checks_anthropic: "USD",
  listing_checks_vision: "USD",
  support_assistant: "EUR",
  stripe_payments: "EUR",
  stripe_refunds_disputes: "EUR",
  stripe_services: "EUR",
};

const productOf = (r: Pick<InvoiceRow, "details">): RevenueKey => ((r.details as { product?: string }).product === "premium_seat" ? "premium_seat" : "buyers_premium");

/** One cost item, in its recorded currency, in a month. */
interface CostItem {
  month: string;
  key: CostKey;
  amount: number;
}

interface StripeFees {
  items: CostItem[];
  otherCurrencies: string[];
}

/** Stripe's fees in the period, from the balance transactions (cents → euros). */
async function stripeFees(start: string, end: string): Promise<StripeFees> {
  const items: CostItem[] = [];
  const other = new Set<string>();
  const params = { created: { gte: Math.floor(Date.parse(start) / 1000), lt: Math.floor(Date.parse(end) / 1000) }, limit: 100 };
  let seen = 0;
  for await (const t of stripe.balanceTransactions.list(params)) {
    if (++seen > 20_000) throw new Error("Too many Stripe transactions for one period: choose a shorter one.");
    // Stripe's own services (Identity, Radar…) are billed as their own transactions: the amount is the cost.
    const service = t.type === "stripe_fee" || t.type === "stripe_fx_fee" || t.type === "tax_fee";
    const cents = service ? -t.amount : t.fee;
    if (!cents) continue;
    if (t.currency !== "eur") {
      other.add(t.currency.toUpperCase());
      continue;
    }
    const key: CostKey = service ? "stripe_services" : t.type === "charge" || t.type === "payment" ? "stripe_payments" : "stripe_refunds_disputes";
    items.push({ month: monthOf(t.created * 1000), key, amount: cents / 100 });
  }
  return { items, otherCurrencies: [...other].sort() };
}

function figures(invoices: Pick<InvoiceRow, "kind" | "net_cents" | "vat_cents" | "total_cents" | "details">[], costs: CostItem[]): FinanceFigures {
  const revenue: RevenueLine[] = (Object.keys(REVENUE_LABELS) as RevenueKey[]).map((key) => ({
    key,
    label: REVENUE_LABELS[key],
    invoices: 0,
    creditNotes: 0,
    netCents: 0,
    vatCents: 0,
    totalCents: 0,
  }));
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
  const lines: CostLine[] = (Object.keys(COST_LABELS) as CostKey[]).map((key) => {
    const mine = costs.filter((c) => c.key === key);
    const amount = mine.reduce((s, c) => s + c.amount, 0);
    const currency = COST_CURRENCY[key];
    return { key, label: COST_LABELS[key], count: mine.length, amount, currency, eur: currency === "USD" ? amount * USD_TO_EUR : amount };
  });
  const costTotalEur = lines.reduce((s, c) => s + c.eur, 0);
  return { revenue, revenueTotal, costs: lines, costTotalEur, resultEur: revenueTotal.netCents / 100 - costTotalEur };
}

export async function financeFor(db: SupabaseClient, period: { from: string; to: string }): Promise<FinanceReport> {
  const { start, end } = periodBounds(period);
  type Inv = Pick<InvoiceRow, "kind" | "net_cents" | "vat_cents" | "total_cents" | "details" | "issued_at">;
  const [{ data: invoices }, { data: checkCosts }, { data: chatCosts }, stripeResult] = await Promise.all([
    db
      .from("invoices")
      .select("kind, net_cents, vat_cents, total_cents, details, issued_at")
      .gte("issued_at", start)
      .lt("issued_at", end)
      .limit(100_000)
      .returns<Inv[]>(),
    db
      .from("listing_check_costs")
      .select("provider, cost_usd, created_at")
      .gte("created_at", start)
      .lt("created_at", end)
      .limit(100_000)
      .returns<{ provider: "anthropic" | "google_vision"; cost_usd: number; created_at: string }[]>(),
    db
      .from("support_chat_messages")
      .select("cost_eur, created_at")
      .eq("role", "assistant")
      .gt("cost_eur", 0)
      .gte("created_at", start)
      .lt("created_at", end)
      .limit(100_000)
      .returns<{ cost_eur: number; created_at: string }[]>(),
    stripeFees(start, end).then(
      (r) => ({ ok: true as const, ...r }),
      (e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }),
    ),
  ]);
  if (!stripeResult.ok) console.error("finance: Stripe fees couldn't be read", stripeResult.error);

  const costs: CostItem[] = [
    ...(checkCosts ?? []).map((c) => ({
      month: monthOf(c.created_at),
      key: (c.provider === "anthropic" ? "listing_checks_anthropic" : "listing_checks_vision") as CostKey,
      amount: Number(c.cost_usd),
    })),
    ...(chatCosts ?? []).map((c) => ({ month: monthOf(c.created_at), key: "support_assistant" as CostKey, amount: Number(c.cost_eur) })),
    ...(stripeResult.ok ? stripeResult.items : []),
  ];
  const inv = invoices ?? [];
  const months = monthsBetween(period.from, period.to).map((month) => ({
    month,
    ...figures(
      inv.filter((r) => monthOf(r.issued_at) === month),
      costs.filter((c) => c.month === month),
    ),
  }));
  return {
    ...period,
    ...figures(inv, costs),
    months,
    stripeError: stripeResult.ok ? null : "Stripe's fees couldn't be loaded right now, so they're left out. Try again later.",
    stripeOtherCurrencies: stripeResult.ok ? stripeResult.otherCurrencies : [],
  };
}

const csvCell = (v: string) => (/[",\n;]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const two = (n: number) => n.toFixed(2);
const four = (n: number) => n.toFixed(4);

function figureRows(label: string, f: FinanceFigures): string[][] {
  return [
    ...f.revenue.map((l) => [
      label,
      "Revenue",
      l.label,
      `${l.invoices} invoices, ${l.creditNotes} credit notes`,
      two(l.netCents / 100),
      two(l.vatCents / 100),
      two(l.totalCents / 100),
      two(l.totalCents / 100),
      "EUR",
    ]),
    [label, "Revenue", "Total revenue", "", two(f.revenueTotal.netCents / 100), two(f.revenueTotal.vatCents / 100), two(f.revenueTotal.totalCents / 100), "", ""],
    ...f.costs.map((c) => [label, "Cost", c.label, String(c.count), four(c.eur), "", four(c.eur), four(c.amount), c.currency]),
    [label, "Cost", "Total costs", "", four(f.costTotalEur), "", four(f.costTotalEur), "", ""],
    [label, "Result", "Revenue without VAT minus costs", "", two(f.resultEur), "", "", "", ""],
  ];
}

/** CSV: every month's lines, then the period's totals (Month = "YYYY-MM to YYYY-MM"). Amounts with a dot. */
export function financeCsv(r: FinanceReport): string {
  const header = ["Month", "Section", "Item", "Count", "Net (EUR)", "VAT (EUR)", "Total (EUR)", "Recorded amount", "Recorded currency"];
  const rows: string[][] = [];
  if (r.months.length > 1) for (const m of r.months) rows.push(...figureRows(m.month, m));
  rows.push(...figureRows(r.from === r.to ? r.from : `${r.from} to ${r.to}`, r));
  if (r.stripeError) rows.push(["", "Note", "Stripe fees not included: they couldn't be loaded", "", "", "", "", "", ""]);
  if (r.stripeOtherCurrencies.length) rows.push(["", "Note", `Stripe fees in ${r.stripeOtherCurrencies.join(", ")} not included`, "", "", "", "", "", ""]);
  return [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
