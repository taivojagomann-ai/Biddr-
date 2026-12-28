/**
 * What the seller is told about a premium seat (DECISIONS.md point 50): one message per reason, shown before the
 * card is charged (the checks run when "Continue to payment" is pressed) or right after a payment that
 * couldn't give the seat. No server-only imports: the dialog (client) and the routes (server) share it.
 */

/** An auction with less than this left can't be featured: the seat would hardly be seen. */
export const SEAT_MIN_REMAINING_MS = 60 * 60 * 1000;

// A refund is told to the cent: "€29", or "€29.50" when the price has cents (formatEur rounds to whole euros).
const euros = (n: number) => `€${Number.isInteger(n) ? n : n.toFixed(2)}`;
const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Tallinn" });

export const SEAT_MESSAGES = {
  /** The car already has an active seat. */
  featured: (untilIso: string | null) => (untilIso ? `This car is already featured until ${dateFormat.format(new Date(untilIso))}.` : "This car is already featured."),
  /** The auction is not scheduled or live. */
  notAvailable: "Only a scheduled or live auction can be featured.",
  /** Every paid place is taken. */
  full: "All featured places are taken right now. Join the waitlist and we'll tell you when one frees up.",
  /** Less than SEAT_MIN_REMAINING_MS left. */
  endsTooSoon: "This auction ends too soon to be featured.",
  /** A real card error from Stripe (a decline, expired card, wrong CVC). */
  declined: "Your card was declined. Try another card.",
  /** The payment went through, the seat couldn't be given, so it was refunded. */
  refunded: (amountEur: number) => `We couldn't feature this car, so we've refunded ${euros(amountEur)} to your card.`,
} as const;

/** The message for a failed `stripe.confirmPayment`: "declined" only for real card errors. */
export function seatPaymentError(e: { type?: string; message?: string }): string {
  if (e.type === "card_error") return SEAT_MESSAGES.declined;
  if (e.type === "validation_error") return e.message ?? "Check your card details and try again.";
  return "The payment didn't go through. Check your connection and try again.";
}
