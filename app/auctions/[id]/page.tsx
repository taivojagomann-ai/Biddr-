import { contactAvailable, type ContactLink } from "@/components/auction/contact-seller";
import { rpcRows } from "@/lib/supabase/rpc-rows";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import { getCarVerticalAffiliate } from "@/lib/carvertical-link";
import { AuctionView } from "@/components/auction/auction-view";
import { PreviewBanner } from "@/components/auction/preview-banner";
import { Button } from "@/components/ui/button";
import { getCurrentAdminId } from "@/lib/admin";
import { PREVIEW_TEXT, isPreviewStatus } from "@/lib/listing-preview";
import { loadSellerInfo } from "@/lib/seller-info";
import { getAdminSupabase, getServerSupabase } from "@/lib/supabase/server";
import { formatKm } from "@/lib/format";
import { CLOSED_STATUSES, bidsWithoutAmounts, forViewer, isClosedStatus, shareResult } from "@/lib/price-visibility";
import { cache } from "react";
import { PostAuctionPanel } from "@/components/post-auction/post-auction-panel";
import { loadPostAuction } from "@/lib/post-auction";
import { DecisionPanel } from "@/app/account/listings/decision-panel";
import { ResetForTesting } from "@/app/account/listings/reset-for-testing";
import { COMMENT_COLUMNS, type SellerInspectionDecision, type Auction, type BidHistoryRow, type CommentRow } from "@/lib/types";

export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The auction as this viewer may see it. A signed-out visitor can't read closed auctions
 * from the database (0038), so the server reads a closed one with the service role; either
 * way, a signed-out visitor gets it without any amounts (DECISIONS.md point 9).
 * Cached per request: the metadata and the page share one read.
 */
const loadAuction = cache(async (id: string): Promise<{ auction: Auction; signedIn: boolean } | null> => {
  if (!UUID_RE.test(id)) return null;
  const supabase = getServerSupabase();
  const [{ data: { user } }, { data }] = await Promise.all([
    supabase.auth.getUser(),
    supabase.from("auctions").select("*").eq("id", id).maybeSingle<Auction>(),
  ]);
  const signedIn = Boolean(user);
  let auction = data;
  if (!auction && !signedIn) {
    const { data: closed } = await getAdminSupabase()
      .from("auctions")
      .select("*")
      .eq("id", id)
      .in("status", [...CLOSED_STATUSES])
      .eq("withdrawn_before_review", false)
      .maybeSingle<Auction>();
    auction = closed;
  }
  return auction ? { auction: forViewer(auction, signedIn), signedIn } : null;
});

/**
 * "2019 · 42,800 km · Tallinn. Live auction on Biddr." or the result. Link previews are
 * public, so a closed auction's result never has an amount: "Sold on Biddr, 21 Nov 2026."
 */
function shareDescription(a: Auction): string {
  const facts = `${a.year} · ${formatKm(a.mileage_km)} · ${a.location_city}.`;
  const result =
    a.status === "live"
      ? "Live auction on Biddr."
      : a.status === "upcoming"
        ? "Upcoming auction on Biddr."
        : isClosedStatus(a.status)
          ? shareResult(a.status, a.bid_count, a.ends_at, a.sold_via, a.result_voided_at)
          : "On Biddr.";
  return `${a.is_demo ? "Demo listing. " : ""}${facts} ${result}`;
}

export async function generateMetadata(props: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const params = await props.params;
  const a = (await loadAuction(params.id))?.auction;
  if (!a) return { title: "Auction not found" };
  const description = shareDescription(a);
  const url = `/auctions/${a.id}`;
  // og:image comes from ./opengraph-image.tsx (absolute via metadataBase in the root layout).
  // Drafts and rejected listings are previews for the seller and admins: keep them out of search engines.
  if (isPreviewStatus(a.status)) return { title: `Preview: ${a.title}`, robots: { index: false, follow: false } };
  return {
    title: a.title,
    description,
    alternates: { canonical: url },
    openGraph: { type: "website", siteName: "Biddr", title: a.title, description, url },
    twitter: { card: "summary_large_image", title: a.title, description, images: [`${url}/opengraph-image`] },
  };
}

export default async function AuctionPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const supabase = getServerSupabase();
  const loaded = await loadAuction(params.id);
  if (!loaded) notFound();
  const { auction } = loaded;

  const [{ data: { user } }, bidsRes, commentsRes] = await Promise.all([
    supabase.auth.getUser(),
    rpcRows<BidHistoryRow>(supabase.rpc("get_bid_history", { p_auction_id: auction.id, p_limit: 100 })),
    supabase.from("comments").select(COMMENT_COLUMNS).eq("auction_id", auction.id)
      .order("created_at", { ascending: true }).returns<CommentRow[]>(),
  ]);

  let heldEur: number | null = null;
  let canComment = false;
  let watching = false;
  if (user) {
    const { data: watchRow } = await supabase
      .from("watchlist")
      .select("auction_id")
      .eq("auction_id", auction.id)
      .eq("user_id", user.id)
      .maybeSingle();
    watching = Boolean(watchRow);
    const { data: me } = await supabase
      .from("profiles")
      .select("username, country")
      .eq("id", user.id)
      .maybeSingle<{ username: string | null; country: string | null }>();
    canComment = Boolean(me?.username?.trim() && me.country);
    const { data: hold } = await supabase
      .from("bid_holds")
      .select("amount")
      .eq("auction_id", auction.id)
      .eq("user_id", user.id)
      .eq("status", "authorized")
      .maybeSingle<{ amount: number }>();
    heldEur = hold?.amount ?? null;
  }

  // "Contact seller" (DECISIONS.md point 14): the buyer's existing conversation, or the
  // contact page (which guides signed-out and incomplete members first).
  let contact: ContactLink | null = null;
  if (contactAvailable(auction, user?.id ?? null)) {
    const { data: conv } = user
      ? await supabase.from("conversations").select("id").eq("auction_id", auction.id).eq("buyer_id", user.id).maybeSingle<{ id: string }>()
      : { data: null };
    contact = conv ? { href: `/account/messages/${conv.id}`, existing: true } : { href: `/auctions/${auction.id}/contact`, existing: false };
  }

  // RLS only returns drafts and rejected listings to their seller and to admins;
  // everyone else got null above and a 404.
  const preview = isPreviewStatus(auction.status);
  let isAdmin = false;
  let rejectionReason: string | null = null;
  let inspectionPending = false;
  // The seller's choice after a rejected dealer report (0016), shown to the seller.
  let decision: { required: boolean; reason: string | null; deadline: string | null; choice: SellerInspectionDecision | null } | null = null;
  if (preview && user) {
    isAdmin = (await getCurrentAdminId()) === user.id;
    if (isAdmin || auction.seller_id === user.id) {
      // auction_private is admin-only: read just this listing's reason and inspection
      // choice with the service role.
      const { data: row } = await getAdminSupabase()
        .from("auction_private")
        .select(
          "rejection_reason, dealer_inspection_provided, inspection_review_status, inspection_review_note, seller_decision_required, seller_decision_deadline, seller_decision",
        )
        .eq("auction_id", auction.id)
        .maybeSingle<{
          rejection_reason: string | null;
          dealer_inspection_provided: boolean | null;
          inspection_review_status: string | null;
          inspection_review_note: string | null;
          seller_decision_required: boolean;
          seller_decision_deadline: string | null;
          seller_decision: SellerInspectionDecision | null;
        }>();
      rejectionReason = auction.status === "rejected" ? row?.rejection_reason ?? null : null;
      // A dealer report Biddr hasn't checked yet.
      inspectionPending = row?.dealer_inspection_provided === true && row.inspection_review_status === "pending";
      if (auction.status === "draft" && auction.seller_id === user.id && (row?.seller_decision_required || row?.seller_decision)) {
        decision = {
          required: row.seller_decision_required,
          reason: row.inspection_review_note,
          deadline: row.seller_decision_deadline,
          choice: row.seller_decision,
        };
      }
    }
  }

  // The sale after the auction (DECISIONS.md point 12a): the seller and the bidder in turn
  // see the panel; everyone else sees only the result ("Reserve not met", "Sold after the auction").
  const postAuction = auction.post_auction_until ? await loadPostAuction(supabase, auction.id, user?.id ?? null) : null;

  return (
    <main className="container py-6">
      {postAuction ? (
        <div className="mb-6">
          <PostAuctionPanel view={postAuction} initialNow={Date.now()} />
        </div>
      ) : null}
      {preview ? (
        <div className="mb-5">
          <PreviewBanner
            heading={PREVIEW_TEXT.privateBanner}
            tone={auction.status === "rejected" ? "warning" : "info"}
            actions={
              <>
                {isAdmin ? (
                  <Button asChild size="sm">
                    <Link href={`/admin/auctions/${auction.id}`}>Open in admin</Link>
                  </Button>
                ) : null}
                {auction.seller_id === user?.id ? (
                  <Button asChild size="sm" variant="outline">
                    <Link href="/account/listings">My listings</Link>
                  </Button>
                ) : null}
              </>
            }
          >
            {auction.status === "rejected" ? (
              <p>
                <span className="font-semibold text-chalk">Not accepted:</span>{" "}
                {rejectionReason ?? "We couldn't accept this listing. Contact us for details."}
              </p>
            ) : decision?.required ? (
              <p>Waiting for your decision about the inspection report.</p>
            ) : (
              <p>{PREVIEW_TEXT.waiting}</p>
            )}
          </PreviewBanner>
          {decision && user ? (
            <div className="mt-3">
              <DecisionPanel
                auctionId={auction.id}
                userId={user.id}
                title={auction.title}
                make={auction.make}
                required={decision.required}
                reason={decision.reason}
                deadline={decision.deadline}
                choice={decision.choice}
              />
            </div>
          ) : null}
        </div>
      ) : null}
      {/* Staging only: the button renders nothing on any other site. */}
      {(isAdmin || auction.seller_id === user?.id) && auction.status !== "draft" && auction.status !== "rejected" ? (
        <div className="mb-4">
          <ResetForTesting auctionId={auction.id} title={auction.title} />
        </div>
      ) : null}
      <AuctionView
        auction={auction}
        bids={auction.price_hidden ? bidsWithoutAmounts(bidsRes.data ?? []) : bidsRes.data ?? []}
        comments={commentsRes.data ?? []}
        userId={user?.id ?? null}
        heldEur={heldEur}
        canComment={canComment}
        watching={watching}
        initialNow={Date.now()}
        preview={preview}
        inspectionPending={inspectionPending}
        seller={await loadSellerInfo(auction)}
        contact={contact}
        carVerticalAffiliate={getCarVerticalAffiliate()}
      />
    </main>
  );
}
