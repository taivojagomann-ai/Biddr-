import { logAdminAction, requireAdmin } from "@/lib/admin";
import { financeCsv, financeFor, financeMonth } from "@/lib/finance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** CSV of one month's revenue and costs, ?month=YYYY-MM (admins with two-step verification only). */
export async function GET(req: Request): Promise<Response> {
  const ctx = await requireAdmin();
  if (!ctx) return new Response("Not found", { status: 404 });
  const month = financeMonth(new URL(req.url).searchParams.get("month"));
  const f = await financeFor(ctx.db, month);
  await logAdminAction(ctx, null, "finance.export", { month });
  return new Response(financeCsv(f), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="biddr-finance-${month}.csv"`,
      "cache-control": "private, no-store",
    },
  });
}
