import { processEmailOutbox } from "@/lib/email/outbox";
import { cronUnauthorized } from "@/lib/cron-auth";
import { getAdminSupabase } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Sends pending emails (lib/email/outbox.ts). Called by the database right after an
 * emailed notification is created and every 5 minutes (call_app_job, migration 0028),
 * with "Authorization: Bearer $CRON_SECRET". Does nothing until SMTP is configured.
 */
export async function GET(req: Request): Promise<Response> {
  const denied = cronUnauthorized(req, "/api/email/send");
  if (denied) return denied;
  return Response.json(await processEmailOutbox(getAdminSupabase()));
}
