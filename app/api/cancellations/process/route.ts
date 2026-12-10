import { NextResponse } from "next/server";
import { getAdminSupabase } from "@/lib/supabase/server";
import { processCases } from "@/lib/cancellation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * pg_cron job (daily, 0047): reminder 7 days after a seller cancellation fee invoice, overdue notice
 * from day 15. Each is sent once. Terms and Conditions section 5.6.
 */
export async function GET(req: Request) {
  if (req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const result = await processCases(getAdminSupabase());
  return NextResponse.json(result);
}
