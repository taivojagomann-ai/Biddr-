// Sold prices and final bids are shown only to signed-in members (DECISIONS.md point 9).
// Ended auctions stay public, but for a signed-out visitor every amount of a closed
// auction is removed on the server before anything is sent: the HTML, the React payload,
// metadata and link previews never carry it. The database enforces the same rule for the
// API and Realtime (migration 0038).
// Shared by Server and Client Components: no client directive, no server-only imports.
import type { AuctionStatus, BidHistoryRow } from "@/lib/types";

/** Auctions that have closed and are public: their amounts are for signed-in members only. */
export const CLOSED_STATUSES = ["ended", "sold", "reserve_not_met", "withdrawn"] as const;

export function isClosedStatus(status: AuctionStatus | string): boolean {
  return (CLOSED_STATUSES as readonly string[]).includes(status);
}

/** A signed-out visitor looking at a closed auction: no amounts. Live and upcoming bids stay public. */
export function pricesHidden(status: AuctionStatus | string, signedIn: boolean): boolean {
  return !signedIn && isClosedStatus(status);
}

type Priced = {
  status: AuctionStatus;
  current_bid: number | null;
  starting_bid: number;
  min_bid_increment?: number;
  final_price?: number | null;
  price_hidden?: boolean;
};

/** The same auction with every amount replaced (null or 0) and `price_hidden` set. */
export function withoutPrices<T extends Priced>(a: T): T {
  const copy: T = { ...a, current_bid: null, starting_bid: 0, price_hidden: true };
  if ("min_bid_increment" in copy) copy.min_bid_increment = 0;
  if ("final_price" in copy) copy.final_price = null;
  return copy;
}

/** Removes the amounts when this viewer mustn't see them; otherwise returns the auction as it is. */
export function forViewer<T extends Priced>(a: T, signedIn: boolean): T {
  return pricesHidden(a.status, signedIn) ? withoutPrices(a) : a;
}

/** Bid history without amounts: usernames and times stay. */
export function bidsWithoutAmounts(bids: BidHistoryRow[]): BidHistoryRow[] {
  return bids.map((b) => ({ ...b, amount: null }));
}

/** The price a sold car was sold at: the agreed price after the auction, or the winning bid. */
export function soldPrice(a: { current_bid: number | null; final_price?: number | null }): number | null {
  return a.final_price ?? a.current_bid;
}

/**
 * "Sold", "Sold after the auction", "Reserve not met", "Ended without bids", "Withdrawn": the
 * result without an amount.
 */
export function resultLabel(status: AuctionStatus | string, bidCount: number, soldVia?: string | null, voided?: string | null): string {
  switch (status) {
    case "sold":
      return soldVia === "post_auction" ? "Sold after the auction" : "Sold";
    case "reserve_not_met":
      return "Reserve not met";
    case "withdrawn":
      // An admin declared the result void after the auction ended: a different thing from a withdrawn listing.
      return voided ? "Result void" : "Withdrawn";
    default:
      return bidCount > 0 ? "Ended" : "Ended without bids";
  }
}

const RESULT_DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Tallinn" });

/** "21 Nov 2026": the day an auction closed, for link previews (no time zone needed at day level). */
export function resultDate(iso: string | null): string | null {
  return iso ? RESULT_DATE.format(new Date(iso)) : null;
}

/** Link-preview result for a closed auction, never with an amount: "Sold on Biddr, 21 Nov 2026." */
export function shareResult(status: AuctionStatus | string, bidCount: number, endsAt: string | null, soldVia?: string | null, voided?: string | null): string {
  const day = resultDate(endsAt);
  const when = day ? `, ${day}` : "";
  switch (status) {
    case "sold":
      return soldVia === "post_auction" ? "Sold after the auction on Biddr." : `Sold on Biddr${when}.`;
    case "reserve_not_met":
      return `Auction ended${when}: reserve not met.`;
    case "withdrawn":
      return voided ? "Result of the auction declared void." : "Auction withdrawn.";
    default:
      return bidCount > 0 ? `Auction ended${when}.` : `Auction ended${when} with no bids.`;
  }
}

/** Where "Sign in to see the price" goes: the sign-in page, back to the same page afterwards. */
export function signInToSeePriceHref(path: string): string {
  return `/login?next=${encodeURIComponent(path)}`;
}
