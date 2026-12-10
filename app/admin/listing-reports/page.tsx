import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LocalDateTime } from "@/components/local-date-time";
import { requireAdmin } from "@/lib/admin";
import { LISTING_REPORT_DECISION_LABELS, LISTING_REPORT_REASON_LABELS, type ListingReportRow } from "@/lib/listing-reports";
import { ResolveForm } from "./resolve-form";

export const metadata: Metadata = { title: "Listing reports" };
export const dynamic = "force-dynamic";

/** Reports about listings (Terms and Conditions section 14, migration 0048): review, decide, email the reporter. */
export default async function AdminListingReportsPage({ searchParams }: { searchParams: { tab?: string } }) {
  const ctx = await requireAdmin();
  if (!ctx) notFound();
  const tab = searchParams.tab === "resolved" ? "resolved" : "open";
  const { data } = await ctx.db
    .from("listing_reports")
    .select("*")
    .eq("status", tab)
    .order("created_at", { ascending: tab === "open" })
    .limit(200)
    .returns<ListingReportRow[]>();
  const rows = data ?? [];
  const ids = Array.from(new Set(rows.map((r) => r.auction_id)));
  const { data: auctions } = ids.length ? await ctx.db.from("auctions").select("id, title, status").in("id", ids).returns<{ id: string; title: string; status: string }[]>() : { data: [] };
  const auctionOf = new Map((auctions ?? []).map((a) => [a.id, a]));

  return (
    <main className="container max-w-4xl py-10">
      <Link href="/admin" className="text-sm underline underline-offset-4">Admin</Link>
      <h1 className="mt-2 font-wide text-3xl font-extrabold tracking-tight">Listing reports</h1>
      <p className="mt-2 max-w-3xl text-sm text-mute">
        Reports sent with “Report this listing” (Terms section 14). Review each one promptly, take the action on the listing yourself (withdraw it or restrict the seller), then record the decision here. The reporter gets your message by email.
      </p>
      <nav aria-label="Reports" className="mt-6 flex gap-4 text-sm">
        {(["open", "resolved"] as const).map((t) => (
          <Link key={t} href={`/admin/listing-reports?tab=${t}`} aria-current={t === tab ? "page" : undefined} className={t === tab ? "font-bold underline underline-offset-4" : "underline underline-offset-4"}>
            {t === "open" ? "Open" : "Resolved"}
          </Link>
        ))}
      </nav>
      {rows.length === 0 ? <p className="mt-4 text-sm text-mute">No reports.</p> : null}
      <ul className="mt-4 space-y-4">
        {rows.map((r) => {
          const a = auctionOf.get(r.auction_id);
          return (
            <li key={r.id} data-listing-report={r.id} className="rounded-lg border border-line bg-panel p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="font-bold">
                  <Link href={`/admin/auctions/${r.auction_id}`} className="underline underline-offset-4">{a?.title ?? "Listing"}</Link>
                </h2>
                <span className="text-sm text-mute"><LocalDateTime iso={r.created_at} /></span>
              </div>
              <p className="mt-1 text-sm"><strong>{LISTING_REPORT_REASON_LABELS[r.reason]}</strong>{a ? ` · listing is ${a.status.replace(/_/g, " ")}` : ""}</p>
              <p className="mt-2 whitespace-pre-wrap text-sm">{r.explanation}</p>
              <p className="mt-2 text-xs text-mute">
                From {r.reporter_email}{r.reporter_id ? " (signed-in member)" : " (not signed in)"}
              </p>
              {r.status === "open" ? (
                <ResolveForm reportId={r.id} />
              ) : (
                <p className="mt-3 text-sm">
                  <strong>{r.decision ? LISTING_REPORT_DECISION_LABELS[r.decision] : ""}</strong>: {r.decision_note}{" "}
                  <span className="text-mute">{r.reporter_informed_at ? "Reporter emailed." : "Reporter not emailed."}</span>
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </main>
  );
}
