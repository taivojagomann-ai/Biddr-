// Reasons for cancelling a bid or declaring a result void (Terms and Conditions section 13). Safe for client code.
export const VOID_REASONS = {
  technical_error: "a technical error affected the auction or the bidding",
  manipulation_or_fraud: "we reasonably suspect manipulation, fraud or a breach of the Terms",
  listing_error: "the listing contained a material error that affected bidding",
  legal_requirement: "the law requires it",
} as const;
export type VoidReason = keyof typeof VOID_REASONS;
export const VOID_REASON_KEYS = Object.keys(VOID_REASONS) as [VoidReason, ...VoidReason[]];
