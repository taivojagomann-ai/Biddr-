import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin";
import { getAdminCounts } from "@/lib/admin-counts";

export const dynamic = "force-dynamic";

/** The admin sidebar's action counts, refreshed as the admin moves between pages. Admins only. */
export async function GET() {
  const ctx = await requireAdmin();
  if (!ctx) return new NextResponse("Not found", { status: 404 });
  return NextResponse.json(await getAdminCounts(ctx.db), { headers: { "Cache-Control": "no-store" } });
}
