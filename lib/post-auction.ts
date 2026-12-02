import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { POST_AUCTION_MAX_OFFERS, type PostAuctionOffer, type PostAuctionTurn, type PostAuctionView } from "@/lib/post-auction-shared";

/**
 * Post-auction sale (DECISIONS.md point 12a, migration 0039): after an auction ends with the
 * reserve not met, the seller has 7 days to agree a sale with the top 3 bidders, one at a time.
 * This reads the state for the signed-in viewer with their own client, so RLS decides what
 * they see: the seller everything, a bidder only their own turn once it has started.
 */

export * from "@/lib/post-auction-shared";

type AuctionBits = {
  id: string;
  title: string;
  seller_id: string;
  status: string;
  post_auction_until: string | null;
  post_auction_closed_at: string | null;
  post_auction_close_reason: string | null;
  sold_via: string | null;
  final_price: number | null;
  buyer_id: string | null;
};

const AUCTION_BITS =
  "id, title, seller_id, status, post_auction_until, post_auction_closed_at, post_auction_close_reason, sold_via, final_price, buyer_id";

/** The panel's data for this viewer, or null when there's no post-auction sale they may see. */
export async function loadPostAuction(db: SupabaseClient, auctionId: string, userId: string | null): Promise<PostAuctionView | null> {
  if (!userId) return null;
  const { data: a } = await db.from("auctions").select(AUCTION_BITS).eq("id", auctionId).maybeSingle<AuctionBits>();
  if (!a?.post_auction_until) return null;
  const role = a.seller_id === userId ? "seller" : "bidder";

  // RLS: the seller gets every turn; a bidder only their own, once it has started.
  const [{ data: turnRows }, { data: offerRows }] = await Promise.all([
    db.from("post_auction_turns").select("*").eq("auction_id", auctionId).order("position").returns<PostAuctionTurn[]>(),
    db.from("post_auction_offers").select("*").eq("auction_id", auctionId).order("created_at").returns<PostAuctionOffer[]>(),
  ]);
  const turns = turnRows ?? [];
  if (role === "bidder" && !turns.some((t) => t.bidder_id === userId)) return null;

  const ids = [...new Set([...turns.map((t) => t.bidder_id), a.seller_id])];
  const { data: people } = await db.from("profiles").select("id, username").in("id", ids).returns<{ id: string; username: string | null }[]>();
  const nameOf = new Map((people ?? []).map((p) => [p.id, p.username ?? "A bidder"]));

  const offers = offerRows ?? [];
  const current = turns.find((t) => t.status === "active") ?? null;
  const mine = role === "bidder" ? (turns.find((t) => t.bidder_id === userId) ?? null) : null;
  const focus = current ?? mine ?? null;
  const open = offers.find((o) => o.status === "open" && Date.parse(o.expires_at) > Date.now()) ?? null;
  const windowOpen =
    a.status === "reserve_not_met" && !a.post_auction_closed_at && Date.parse(a.post_auction_until) > Date.now();
  const offersWithCurrent = current ? offers.filter((o) => o.bidder_id === current.bidder_id).length : 0;
  const myTurnActive = role === "seller" ? Boolean(current) : current?.bidder_id === userId;
  const next = role === "seller" ? (turns.find((t) => t.status === "waiting") ?? null) : null;

  // The conversation between the two, if they already have one (RLS: their own).
  const buyer = role === "seller" ? focus?.bidder_id : userId;
  const { data: conv } = buyer
    ? await db.from("conversations").select("id").eq("auction_id", auctionId).eq("buyer_id", buyer).maybeSingle<{ id: string }>()
    : { data: null };

  return {
    role,
    auctionId,
    title: a.title,
    until: a.post_auction_until,
    windowOpen,
    closeReason: a.post_auction_close_reason,
    sold: a.status === "sold" && a.sold_via === "post_auction"
      ? { price: a.final_price ?? 0, buyerName: a.buyer_id ? (nameOf.get(a.buyer_id) ?? "the buyer") : "the buyer", youBought: a.buyer_id === userId }
      : null,
    sellerName: nameOf.get(a.seller_id) ?? "The seller",
    turns: turns.map((t) => ({ ...t, username: nameOf.get(t.bidder_id) ?? "A bidder" })),
    current: current ? { ...current, username: nameOf.get(current.bidder_id) ?? "A bidder" } : null,
    myTurn: mine ? { ...mine, username: nameOf.get(mine.bidder_id) ?? "You" } : null,
    offers: (focus ? offers.filter((o) => o.bidder_id === focus.bidder_id) : []).map((o) => ({
      ...o,
      fromName: o.from_user_id === userId ? "You" : (nameOf.get(o.from_user_id) ?? "The other side"),
    })),
    open: open && focus && open.bidder_id === focus.bidder_id ? open : null,
    canAct: windowOpen && myTurnActive,
    offersLeft: Math.max(0, POST_AUCTION_MAX_OFFERS - offersWithCurrent),
    next: windowOpen && !current && next ? { username: nameOf.get(next.bidder_id) ?? "the next bidder", highestBid: next.highest_bid } : null,
    conversationHref: conv ? `/account/messages/${conv.id}` : null,
    userId,
  };
}

/** Error codes from the 0039 functions, in plain words. */
export function postAuctionError(message: string | undefined, detail?: string | null): string {
  switch (message) {
    case "NOT_AUTHENTICATED":
      return "Sign in first.";
    case "NOT_YOUR_TURN":
      return "It isn't your turn to agree a sale for this car.";
    case "TOO_LOW": {
      const min = Number(detail);
      return Number.isFinite(min) && min > 0
        ? `The offer must be at least €${min.toLocaleString("en-IE")}, this bidder's highest bid.`
        : "The offer must be at least this bidder's highest bid.";
    }
    case "OFFER_WAITING":
      return "Your offer is still open. Wait for the answer.";
    case "MAX_OFFERS":
      return `You've reached the limit of ${POST_AUCTION_MAX_OFFERS} offers with this bidder.`;
    case "WINDOW_CLOSED":
      return "The 7 days to agree a sale after the auction have ended.";
    case "TURN_ACTIVE":
      return "You can offer the car to the next bidder once the current bidder has declined or not answered.";
    case "NO_NEXT_BIDDER":
      return "There's no other eligible bidder.";
    case "OFFER_NOT_OPEN":
      return "This offer is no longer open. Reload the page.";
    case "NOT_FOR_YOU":
      return "Only the other side can accept this offer.";
    case "NO_OPEN_OFFER":
      return "There's no offer to decline. Reload the page.";
    case "NOT_SELLER":
      return "Only the seller can do this.";
    default:
      return "That didn't work. Reload the page and try again.";
  }
}
