// Admin notices and the statement of reasons (Terms and Conditions sections 3, 12, 13; Digital Services Act).
// Safe for client code. One template builds every notice about a block, a removal, a suspension or a change to an auction.

/** Why Biddr acted. The admin picks one and may add a note. */
export const NOTICE_CATEGORIES = {
  technical_error: "a technical error affected the auction or the bidding",
  manipulation_or_fraud: "we reasonably suspect manipulation or fraud",
  breach_of_terms: "a breach of the Terms and Conditions",
  listing_error: "the listing contained a material error",
  unpaid_fees: "unpaid fees owed to Biddr",
  legal_requirement: "the law requires it",
  seller_request: "the seller asked for it",
  other: "another reason, explained below",
} as const;
export type NoticeCategory = keyof typeof NOTICE_CATEGORIES;
export const NOTICE_CATEGORY_KEYS = Object.keys(NOTICE_CATEGORIES) as [NoticeCategory, ...NoticeCategory[]];
export const NOTICE_CATEGORY_LABELS: Record<NoticeCategory, string> = {
  technical_error: "Technical error",
  manipulation_or_fraud: "Suspected manipulation or fraud",
  breach_of_terms: "Breach of the Terms",
  listing_error: "Material error in the listing",
  unpaid_fees: "Unpaid fees",
  legal_requirement: "Legal requirement",
  seller_request: "The seller asked for it",
  other: "Other (explain in the note)",
};

/** The last line of every statement of reasons. */
export const CHALLENGE_LINE = "You can challenge this decision within 6 months by replying to this email or contacting support@biddr.org.";

/** The 30 days' notice before ending a Business Seller account (Terms and Conditions section 3). */
export const BUSINESS_NOTICE_DAYS = 30;

export type NoticeKind =
  | "auction_paused"
  | "auction_resumed"
  | "auction_extended"
  | "auction_withdrawn"
  | "block_bidding"
  | "block_selling"
  | "block_messaging"
  | "business_suspended"
  | "business_terminated"
  | "business_rejected"
  | "listing_report_decision";

export interface NoticeData {
  kind: NoticeKind;
  category?: NoticeCategory | null;
  category_text?: string | null;
  note?: string | null;
  /** Who gets this: the person the decision is about ("subject") or someone who is only informed ("bidder"). */
  audience?: "subject" | "bidder";
  /** New end time (auction_resumed, auction_extended) or the end of the notice period (business_terminated). */
  ends_at?: string | null;
  /** business_terminated: true when it takes effect at once (legal requirement or a serious breach). */
  immediate?: boolean;
  /** listing_report_decision: the decision, in words. */
  decision_text?: string | null;
}

const when = (iso: string | null | undefined): string =>
  iso ? new Date(iso).toLocaleString("en-GB", { dateStyle: "long", timeStyle: "short", timeZone: "UTC" }) + " UTC" : "";

/** Same words in the app and in the email. `car` is the listing's title, where the notice is about one. */
export function noticeContent(d: NoticeData, car: string): { heading: string; summary: string; effect: string } {
  const bidder = d.audience === "bidder";
  switch (d.kind) {
    case "auction_paused":
      return {
        heading: "The auction is paused",
        summary: `${car} is paused. No bids are accepted until Biddr resumes it.`,
        effect: bidder
          ? "No bids are accepted while it is paused, and the time left does not run. Your bids and card holds stay as they are."
          : "No bids are accepted while it is paused, and the time left does not run. We will move the end time forward by the length of the pause when we resume it.",
      };
    case "auction_resumed":
      return {
        heading: "The auction is open again",
        summary: `${car} is open for bids again${d.ends_at ? `. It now ends ${when(d.ends_at)}` : ""}.`,
        effect: `Bidding is open again.${d.ends_at ? ` The auction now ends ${when(d.ends_at)}. The end time moved forward by the length of the pause, and at least 15 minutes remain.` : ""}`,
      };
    case "auction_extended":
      return {
        heading: "The auction end time changed",
        summary: `The end time of ${car} changed${d.ends_at ? `: it now ends ${when(d.ends_at)}` : ""}.`,
        effect: `The auction now ends ${when(d.ends_at)}. Your bids and card holds stay as they are.`,
      };
    case "auction_withdrawn":
      return {
        heading: "The auction was withdrawn",
        summary: `${car} was withdrawn by Biddr. No one wins the car.`,
        effect: bidder
          ? "The auction is over and no one wins the car. Card holds are released and no buyer fee is payable."
          : "The auction is over and no one wins the car. Card holds are released. A cancellation fee may apply under section 5.6 of the Terms and Conditions; if so, we will tell you separately.",
      };
    case "block_bidding":
      return {
        heading: "You can't bid on Biddr for now",
        summary: "Biddr blocked your account from bidding.",
        effect: "You can't place bids until we lift the block. The rest of your account, and any sale that is already under way, stays open.",
      };
    case "block_selling":
      return {
        heading: "You can't list cars on Biddr for now",
        summary: "Biddr blocked your account from selling.",
        effect: "You can't create listings until we lift the block. Your listings that are already live and any sale that is already under way are not affected unless we tell you so.",
      };
    case "block_messaging":
      return {
        heading: "You can't send messages on Biddr for now",
        summary: "Biddr blocked your account from messaging.",
        effect: "You can't send messages until we lift the block. You can still read your conversations and use the rest of your account.",
      };
    case "business_suspended":
      return {
        heading: "Your business seller account is suspended",
        summary: "Biddr suspended your business seller account with immediate effect.",
        effect: "Your business listings can't be scheduled while the suspension lasts. Listings that are already live and sales that are under way are not affected unless we tell you so. We will tell you when the suspension ends.",
      };
    case "business_terminated":
      return {
        heading: "Your business seller account will be ended",
        summary: d.immediate ? "Biddr ended your business seller account with immediate effect." : `Biddr will end your business seller account on ${when(d.ends_at)}.`,
        effect: d.immediate
          ? "Your business seller account ends now. Sales that are already under way continue."
          : `You have 30 days' notice: your business seller account ends on ${when(d.ends_at)}. Until then you can use it as before. Sales that are under way at that time continue.`,
      };
    case "listing_report_decision":
      return {
        heading: "We reviewed your report",
        summary: `We reviewed your report about ${car}. Our decision: ${d.decision_text ?? "see the note below"}.`,
        effect: "You don't need to do anything. If you disagree, you can reply to the email we sent you.",
      };
    case "business_rejected":
      return {
        heading: "Your business profile can't be accepted yet",
        summary: "Your business profile needs changes before it can be checked.",
        effect: "Your business listings can't be scheduled until the profile is checked. Change what we describe and save it again, and we will check it again.",
      };
  }
}

/** The statement of reasons as paragraphs: decision, reason, what it means, who decided, and how to challenge it. */
export function noticeParagraphs(d: NoticeData, car: string): string[] {
  const c = noticeContent(d, car);
  const reason = d.category ? NOTICE_CATEGORIES[d.category] : d.category_text;
  const out = [c.summary];
  if (reason) out.push(`Reason: ${reason}.`);
  if (d.note) out.push(d.note);
  out.push(`What this means: ${c.effect}`);
  if (d.audience === "bidder") return out;
  out.push("A person at Biddr made this decision. No automated system decided it.");
  out.push(CHALLENGE_LINE);
  return out;
}
