/** Why closing an account is refused (the codes account_closure_blockers() returns) and the text shown. */
export type ClosureBlocker =
  | "active_listing"
  | "active_bid"
  | "payment_pending"
  | "open_transaction"
  | "cancellation_fee"
  | "blocked"
  | "admin"
  | "not_found";

export const CLOSURE_BLOCKER_TEXT: Record<ClosureBlocker, string> = {
  active_listing: "You have a listing that is live, scheduled, or still in its sale window after the auction.",
  active_bid: "You are bidding on a live auction, or you are in line for a sale after an auction.",
  payment_pending: "A buyer's premium payment is still being settled.",
  open_transaction:
    "You have an open transaction. It ends when the seller marks the sale completed, or 60 days after the buyer's premium was paid, whichever comes first.",
  cancellation_fee: "A cancellation fee invoice is unpaid.",
  blocked: "Biddr has limited your account. A limit stays until Biddr lifts it.",
  admin: "Administrator accounts are closed by Biddr, not from this page.",
  not_found: "This account is already closed.",
};

export const CLOSURE_OTHER_REQUESTS = "For other requests about your data, contact privacy@biddr.org.";

/** Listings rejected for suspected fraud are kept this long after the rejection. */
export const FRAUD_RETENTION_MONTHS = 12;
