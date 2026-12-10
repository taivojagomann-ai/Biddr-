/** Mirrors public.buyers_premium(): 5% of the hammer price, min €350, max €3,500. */
export const PREMIUM_RATE = 0.05;
export const PREMIUM_MIN = 350;
export const PREMIUM_MAX = 3500;

export function buyersPremium(amount: number): number {
  return Math.min(PREMIUM_MAX, Math.max(PREMIUM_MIN, Math.round(amount * PREMIUM_RATE)));
}

/**
 * The card hold (Bidding Terms section 4): the buyer fee on the bid, plus a 20% buffer so small
 * raises don't need a new hold, never more than the largest possible buyer fee.
 * `buyersPremium(bid)` is the least a hold must cover for that bid to be accepted.
 */
export const HOLD_BUFFER = 0.2;

export function holdForBid(amount: number): number {
  return Math.min(PREMIUM_MAX, Math.ceil(buyersPremium(amount) * (1 + HOLD_BUFFER)));
}

/** Does a hold of `heldEur` cover a bid of `amount`? Holds placed before 0044 (EUR 500) still count for bids they cover. */
export function holdCovers(heldEur: number | null | undefined, amount: number): boolean {
  return (heldEur ?? 0) >= buyersPremium(amount);
}

export function minNextBid(a: { current_bid: number | null; starting_bid: number; min_bid_increment: number }): number {
  return a.current_bid === null ? a.starting_bid : a.current_bid + a.min_bid_increment;
}

export const QUICK_INCREMENTS = [250, 500, 1000] as const;
