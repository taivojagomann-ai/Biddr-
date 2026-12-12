import { getAdminSupabase } from "@/lib/supabase/server";
import { INSPECTION_BUCKET } from "@/lib/admin-schemas";
import { REPORT_BUCKET } from "@/lib/sell";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Private = { dealer_report_paths: string[] | null; history_report_paths: string[] | null };
type Public = { inspection_report_url: string | null };

/** The storage path of a public URL in the inspection-reports bucket. */
function publicCopyPath(url: string | null): string | null {
  if (!url) return null;
  const i = url.indexOf(`/${INSPECTION_BUCKET}/`);
  return i < 0 ? null : decodeURIComponent(url.slice(i + INSPECTION_BUCKET.length + 2).split("?")[0] ?? "") || null;
}

/**
 * Deletes the seller's inspection and history report files 12 months after the auction ended
 * (DECISIONS.md point 29). pg_cron calls this daily with CRON_SECRET (migration 0052). Auctions with
 * an open dispute are not returned by reports_due_for_purge: they are purged on a later run, once
 * everything is closed. Files go first; if one can't be deleted the auction is tried again next run.
 * The listing keeps a public note that a report existed; the "Dealer inspected" badge stays.
 */
export async function GET(req: Request): Promise<Response> {
  if (req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const db = getAdminSupabase();
  const { data: due, error } = await db.rpc("reports_due_for_purge", { p_limit: 100 });
  if (error) return Response.json({ error: error.message }, { status: 500 });

  let purged = 0;
  let failed = 0;
  for (const row of (due ?? []) as { auction_id: string }[]) {
    const id = row.auction_id;
    try {
      const { data: priv } = await db.from("auction_private").select("dealer_report_paths, history_report_paths").eq("auction_id", id).maybeSingle<Private>();
      const { data: pub } = await db.from("auctions").select("inspection_report_url").eq("id", id).maybeSingle<Public>();
      const dealer = Array.isArray(priv?.dealer_report_paths) ? priv.dealer_report_paths : [];
      const history = Array.isArray(priv?.history_report_paths) ? priv.history_report_paths : [];
      const copy = publicCopyPath(pub?.inspection_report_url ?? null);

      if (dealer.length + history.length > 0) {
        const { error: e } = await db.storage.from(REPORT_BUCKET).remove([...dealer, ...history]);
        if (e) throw new Error(e.message);
      }
      if (copy) {
        const { error: e } = await db.storage.from(INSPECTION_BUCKET).remove([copy]);
        if (e) throw new Error(e.message);
      }

      const now = new Date().toISOString();
      const { error: e1 } = await db.from("auction_private").update({ dealer_report_paths: [], history_report_paths: [], reports_purged_at: now }).eq("auction_id", id);
      if (e1) throw new Error(e1.message);
      const { error: e2 } = await db
        .from("auctions")
        .update({
          inspection_report_url: null,
          ...(dealer.length > 0 || copy ? { inspection_report_purged_at: now } : {}),
          ...(history.length > 0 ? { history_report_purged_at: now } : {}),
        })
        .eq("id", id);
      if (e2) throw new Error(e2.message);
      purged += 1;
    } catch (e) {
      failed += 1;
      console.error("report purge failed", id, e instanceof Error ? e.message : e);
    }
  }
  return Response.json({ due: due?.length ?? 0, purged, failed });
}
