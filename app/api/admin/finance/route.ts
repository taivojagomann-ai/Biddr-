import { logAdminAction, requireAdmin } from "@/lib/admin";
import { financeCsv, financeFor, financePeriod } from "@/lib/finance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** CSV of revenue and costs for ?from=YYYY-MM&to=YYYY-MM (or ?month=YYYY-MM); admins with two-step verification only. */
export async function GET(req: Request): Promise<Response> {
  const ctx = await requireAdmin();
  if (!ctx) return new Response("Not found", { status: 404 });
  const q = new URL(req.url).searchParams;
  const period = financePeriod({ from: q.get("from"), to: q.get("to"), month: q.get("month") });
  const report = await financeFor(ctx.db, period);
  await logAdminAction(ctx, null, "finance.export", period);
  const name = period.from === period.to ? period.from : `${period.from}-to-${period.to}`;
  return new Response(financeCsv(report), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="biddr-finance-${name}.csv"`,
      "cache-control": "private, no-store",
    },
  });
}
