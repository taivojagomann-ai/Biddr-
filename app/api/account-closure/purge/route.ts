import { getAdminSupabase } from "@/lib/supabase/server";
import { cronUnauthorized } from "@/lib/cron-auth";
import { removeFolder } from "@/lib/account-closure";
import { FRAUD_RETENTION_MONTHS } from "@/lib/account-closure-shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Row = { auction_id: string; rejected_at: string; auction: { seller_id: string; status: string } };

/**
 * Listings rejected for suspected fraud or a failed fake-listing check are kept, with
 * their files, for 12 months (also after the seller closed the account). Then: their
 * check files are deleted, and if the seller's account is closed the listing and all
 * its files are deleted too. pg_cron calls this daily with CRON_SECRET (migration 0050).
 */
export async function GET(req: Request): Promise<Response> {
  const denied = cronUnauthorized(req, "/api/account-closure/purge");
  if (denied) return denied;
  const db = getAdminSupabase();
  const cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - FRAUD_RETENTION_MONTHS);
  const { data, error } = await db
    .from("auction_private")
    .select("auction_id, rejected_at, auction:auctions!inner(seller_id, status)")
    .eq("rejection_category", "fraud_suspected")
    .eq("auction.status", "rejected")
    .lt("rejected_at", cutoff.toISOString())
    .limit(100)
    .returns<Row[]>();
  if (error) return Response.json({ error: error.message }, { status: 500 });

  let purged = 0;
  for (const r of data ?? []) {
    const sellerId = r.auction.seller_id;
    const { data: seller } = await db.from("profiles").select("closed_at").eq("id", sellerId).maybeSingle<{ closed_at: string | null }>();
    const keepNone = new Set<string>();
    try {
      if (seller?.closed_at) {
        for (const b of ["auction-photos", "inspection-reports", "inspection-uploads"]) {
          await removeFolder(db, b, `${sellerId}/${r.auction_id}`, keepNone);
        }
        const { error: delError } = await db.from("auctions").delete().eq("id", r.auction_id);
        if (delError) throw new Error(delError.message);
      } else {
        // The seller still has an account: only the check files go; the listing stays rejected.
        const { data: v } = await db
          .from("listing_verifications")
          .select("registration_paths, authorisation_paths, vin_photo_path, odometer_photo_path")
          .eq("auction_id", r.auction_id)
          .is("files_purged_at", null)
          .maybeSingle<{ registration_paths: string[]; authorisation_paths: string[]; vin_photo_path: string | null; odometer_photo_path: string | null }>();
        if (!v) continue;
        const paths = [...v.registration_paths, ...v.authorisation_paths, v.vin_photo_path, v.odometer_photo_path].filter((p): p is string => Boolean(p));
        if (paths.length) await db.storage.from("inspection-uploads").remove(paths);
        await db
          .from("listing_verifications")
          .update({ registration_paths: [], authorisation_paths: [], vin_photo_path: null, odometer_photo_path: null, files_purged_at: new Date().toISOString() })
          .eq("auction_id", r.auction_id);
      }
      purged += 1;
    } catch (e) {
      console.error("account closure purge failed", r.auction_id, e instanceof Error ? e.message : e);
    }
  }
  return Response.json({ purged });
}
