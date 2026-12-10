// Post-auction sale (DECISIONS.md point 12a): types and limits shared by the server and the
// browser. No client directive and no server-only imports.

/** How long the seller has after the auction ends. */
export const POST_AUCTION_DAYS = 7;
/** How long an offer stays open (or until the window closes, whichever is first). */
export const POST_AUCTION_OFFER_HOURS = 48;
/** At most this many offers between the seller and one bidder. */
export const POST_AUCTION_MAX_OFFERS = 6;
/** How many bidders can take part, in order of their highest bid. */
export const POST_AUCTION_BIDDERS = 3;
/** A buyer with no saved card has this long to add one and pay the premium. */
export const POST_AUCTION_CARD_HOURS = 48;

/** Terms and Conditions section 6: a sale outside Biddr within 6 months after the auction still carries the buyer fee. */
export const OFF_PLATFORM_NOTICE =
  "If you sell or buy this car outside Biddr within 6 months after the auction ends, the buyer fee is still payable (Terms and Conditions, section 6).";
export const POST_AUCTION_RULE = "During these 7 days, selling or buying this car outside Biddr between you isn't allowed.";
export const POST_AUCTION_SOLD_LABEL = "Sold after the auction";

export type TurnStatus = "waiting" | "active" | "declined" | "lapsed" | "won";
export type OfferStatus = "open" | "accepted" | "declined" | "countered" | "expired" | "withdrawn";

export interface PostAuctionTurn {
  auction_id: string;
  bidder_id: string;
  position: number;
  highest_bid: number;
  status: TurnStatus;
  started_at: string | null;
  ended_at: string | null;
}

export interface PostAuctionOffer {
  id: string;
  auction_id: string;
  bidder_id: string;
  from_user_id: string;
  to_user_id: string;
  amount: number;
  status: OfferStatus;
  expires_at: string;
  created_at: string;
  responded_at: string | null;
}

export interface PostAuctionView {
  role: "seller" | "bidder";
  auctionId: string;
  title: string;
  /** The window's end. */
  until: string;
  windowOpen: boolean;
  /** Why the window closed: 'sold', 'expired', 'withdrawn', 'relisted' or an admin's reason. */
  closeReason: string | null;
  /** Sold after the auction. */
  sold: { price: number; buyerName: string; youBought: boolean } | null;
  sellerName: string;
  /** The seller: every eligible bidder in order. A bidder: only their own turn. */
  turns: (PostAuctionTurn & { username: string })[];
  /** The bidder whose turn it is now. */
  current: (PostAuctionTurn & { username: string }) | null;
  /** A bidder's own turn. */
  myTurn: (PostAuctionTurn & { username: string }) | null;
  /** Offers with the bidder in focus (the current one, or the viewer as bidder), oldest first. */
  offers: (PostAuctionOffer & { fromName: string })[];
  open: PostAuctionOffer | null;
  /** The viewer may make offers and answer them now. */
  canAct: boolean;
  offersLeft: number;
  /** The seller may offer the car to this bidder now. */
  next: { username: string; highestBid: number } | null;
  conversationHref: string | null;
  userId: string;
}

export const TURN_STATUS_TEXT: Record<TurnStatus, string> = {
  waiting: "Waiting",
  active: "In turn now",
  declined: "Declined",
  lapsed: "Didn't answer in time",
  won: "Agreed a sale",
};

export const OFFER_STATUS_TEXT: Record<OfferStatus, string> = {
  open: "Open",
  accepted: "Accepted",
  declined: "Declined",
  countered: "Countered",
  expired: "Expired",
  withdrawn: "Closed",
};
