/** Maps stable error codes raised by place_bid / API routes to user-facing copy. */
export type BidErrorCode =
  | "NOT_AUTHENTICATED" | "NOT_VERIFIED" | "HOLD_REQUIRED" | "AUCTION_NOT_FOUND" | "AUCTION_NOT_LIVE" | "AUCTION_PAUSED"
  | "AUCTION_ENDED" | "OWN_AUCTION" | "ALREADY_LEADING" | "BID_TOO_LOW" | "INVALID_AMOUNT" | "DEMO_AUCTION"
  | "HOLD_TOO_SMALL" | "HOLD_RENEWAL_NEEDED" | "PROFILE_INCOMPLETE" | "TERMS_NOT_ACCEPTED" | "TERMS_VERSION_MISMATCH" | "BIDDING_BLOCKED" | "WITHDRAWAL_ACK_REQUIRED" | "FEE_BLOCKED";

const MESSAGES: Record<BidErrorCode, string> = {
  NOT_AUTHENTICATED: "Sign in to place a bid.",
  NOT_VERIFIED: "Confirm your card to become a verified bidder.",
  HOLD_REQUIRED: "Place the refundable card hold before your first bid on this car.",
  HOLD_TOO_SMALL: "Your card hold doesn't cover the buyer's premium on this bid. We'll increase it.",
  HOLD_RENEWAL_NEEDED: "We couldn't renew your card hold. Add a card to keep bidding on this car.",
  AUCTION_NOT_FOUND: "This auction no longer exists.",
  AUCTION_NOT_LIVE: "Bidding hasn't opened on this car yet.",
  AUCTION_ENDED: "Bidding has closed on this car.",
  AUCTION_PAUSED: "Auction paused. Bidding is turned off until it is resumed.",
  OWN_AUCTION: "You can't bid on your own car.",
  ALREADY_LEADING: "You already have the high bid.",
  BID_TOO_LOW: "Someone bid first. Raise your bid to at least the new minimum.",
  INVALID_AMOUNT: "Enter a bid in whole euros.",
  DEMO_AUCTION: "This is a demo listing. Bidding is turned off.",
  PROFILE_INCOMPLETE: "Finish your profile before you bid: add your username, full name, country and phone.",
  TERMS_NOT_ACCEPTED: "Accept the bidding terms before you bid.",
  TERMS_VERSION_MISMATCH: "The bidding terms have just been updated. Read the new version and accept it to continue.",
  WITHDRAWAL_ACK_REQUIRED: "Confirm that Biddr may start its service now and that your right of withdrawal ends when the auction ends, then place your bid.",
  FEE_BLOCKED: "You have an unpaid seller cancellation fee. Until it is paid, you can't create listings, place bids or buy paid features.",
  BIDDING_BLOCKED: "Your bidding is blocked because a buyer's premium wasn't paid in time. Contact Biddr if you think this is a mistake.",
};

export function isBidErrorCode(v: string): v is BidErrorCode {
  return v in MESSAGES;
}

export function bidErrorMessage(raw: string | undefined): string {
  if (raw && isBidErrorCode(raw)) return MESSAGES[raw];
  return "Your bid didn't go through. Check your connection and try again.";
}
