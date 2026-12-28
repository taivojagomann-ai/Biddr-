// Wording and links for notifications (0009). The database stores only the type
// and ids/data, so all text is built here and can be translated later.
// Shared by the header bell and /account/notifications.
import { formatDateTime } from "@/lib/zoned-time";
import { formatEur } from "@/lib/format";
import { NOTICE_CATEGORIES, noticeContent, type NoticeData } from "@/lib/notice-shared";
import type { NotificationRow, NotificationType } from "@/lib/types";

export const NOTIFICATION_COLUMNS =
  "id,type,auction_id,comment_id,actor_id,data,read_at,created_at,auction:auctions(title)" as const;

export const BELL_LIMIT = 20;
export const PAGE_SIZE = 50;

const TYPES: readonly NotificationType[] = [
  "question", "answer", "outbid", "listing_approved", "listing_rejected",
  "auction_live", "auction_ended", "auction_won", "listing_submitted",
  "watch_ending_soon", "watch_live", "inspection_rejected",
  "withdrawal_approved", "withdrawal_declined",
  "seller_decided", "inspection_decision_reminder", "inspection_decision_expired",
  "history_report_rejected",
  "premium_due", "premium_paid", "premium_failed", "make_suggested",
  "premium_reminder", "premium_unpaid", "buyer_did_not_pay", "second_chance_offer", "second_chance_closed", "bidding_unblocked",
  "new_message", "report_opened", "report_resolved", "account_blocked", "selling_unblocked",
  "viewing_update", "conversation_reported", "messaging_unblocked",
  "identity_required", "identity_verified", "listing_on_hold", "listing_needs_check",
  "receipt_ready", "listing_edited",
  "premium_seat_paid", "premium_seat_refunded", "premium_seat_available", "premium_seat_problem",
  "post_auction_opened", "post_auction_turn", "post_auction_offer", "post_auction_accepted", "post_auction_declined", "post_auction_expiring", "post_auction_turn_passed", "post_auction_turn_ended", "post_auction_closed",
  "support_handover", "support_message", "support_reply", "chatbot_budget",
  "business_submitted", "business_checked", "business_needs_changes",
  "hold_renewal_needed",
  "cancellation_fee_invoiced", "cancellation_fee_reminder", "cancellation_fee_overdue", "cancellation_fee_paid",
  "bid_cancelled", "result_voided", "admin_notice",
];

export function isNotificationType(v: unknown): v is NotificationType {
  return typeof v === "string" && (TYPES as readonly string[]).includes(v);
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const eur = (v: unknown) => (typeof v === "number" ? formatEur(v) : "the fee");
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

export interface NotificationCopy {
  /** One line, e.g. "You've been outbid on 2019 BMW M2 Competition (new bid €38,750)". */
  text: string;
  /** Car title for the second line, when the text doesn't already contain it. */
  title: string | null;
}

/** `tz`: the viewer's time zone for dates in the text (useTimeZone() in components). */
export function notificationCopy(n: NotificationRow, tz = "UTC"): NotificationCopy {
  const title = n.auction?.title ?? null;
  const car = title ?? "a car";
  const withTitle = (text: string): NotificationCopy => ({ text, title });
  const titled = (text: string): NotificationCopy => ({ text, title: null });

  switch (n.type) {
    case "question":
      return titled(`New question on ${car}`);
    case "answer":
      return withTitle("The seller answered your question");
    case "outbid": {
      const amount = num(n.data.amount);
      return titled(`You've been outbid on ${car}${amount !== null ? ` (new bid ${formatEur(amount)})` : ""}`);
    }
    case "listing_approved": {
      const starts = str(n.data.starts_at);
      return withTitle(starts ? `Your listing was approved. Bidding starts ${formatDateTime(starts, tz)}.` : "Your listing was approved.");
    }
    case "listing_rejected":
      return withTitle("Your listing wasn't accepted");
    case "auction_live":
      return withTitle("Your auction is live");
    case "auction_ended": {
      const bid = num(n.data.final_bid);
      const status = str(n.data.status);
      if (status === "sold" && bid !== null) return withTitle(`Your auction ended: sold for ${formatEur(bid)}`);
      if (status === "reserve_not_met") {
        return withTitle(`Your auction ended below the reserve${bid !== null ? ` (high bid ${formatEur(bid)})` : ""}`);
      }
      return withTitle(bid === null ? "Your auction ended with no bids" : "Your auction ended");
    }
    case "auction_won": {
      const bid = num(n.data.final_bid);
      return titled(`You won ${car}${bid !== null ? ` for ${formatEur(bid)}` : ""}`);
    }
    case "listing_submitted":
      return withTitle("New car submitted for review");
    case "watch_ending_soon":
      return titled(`${car} ends in less than an hour`);
    case "watch_live":
      return titled(`${car} is now live`);
    case "withdrawal_approved":
      return withTitle("Your withdrawal request was approved. The auction is withdrawn.");
    case "withdrawal_declined": {
      const note = str(n.data.note);
      return withTitle(`Your withdrawal request was declined${note ? `: ${note}` : "."}`);
    }
    case "inspection_rejected": {
      const reason = str(n.data.reason);
      return withTitle(`Your inspection report wasn't accepted${reason ? `: ${reason}` : ""}. Choose how to continue.`);
    }
    case "seller_decided":
      return titled(
        `${car}: seller chose ${n.data.decision === "new_report" ? "a new report" : "to list without an inspection"}`,
      );
    case "inspection_decision_reminder": {
      const deadline = str(n.data.deadline);
      return withTitle(
        `Please choose how to continue${deadline ? ` by ${formatDateTime(deadline, tz)}` : " soon"}: upload a new inspection report or list without an inspection. Otherwise the listing is withdrawn.`,
      );
    }
    case "inspection_decision_expired":
      return withTitle("Your listing was withdrawn: no response after the inspection report was rejected.");
    case "premium_due": {
      const due = str(n.data.due_at);
      const by = due ? ` by ${formatDateTime(due, tz)}` : "";
      if (n.data.add_card) {
        return withTitle(`Add a card and pay the buyer's premium on My purchases${by} to complete your purchase after the auction.`);
      }
      return withTitle(
        n.data.reason === "failed"
          ? `Your card was declined for the buyer's premium. Please pay it on My purchases${by}.`
          : `Your bank needs you to confirm the buyer's premium. Please complete the payment on My purchases${by}.`,
      );
    }
    case "premium_paid":
      return withTitle(
        n.data.role === "seller"
          ? "The buyer paid the buyer's premium. Their contact details are on My listings."
          : "Buyer's premium paid. The seller's contact details are on My purchases.",
      );
    case "make_suggested":
      return withTitle(`New make suggested: ${str(n.data.make) ?? "unknown"}`);
    case "premium_reminder": {
      const due = str(n.data.due_at);
      return withTitle(
        `Reminder: please pay the buyer's premium on My purchases${due ? ` by ${formatDateTime(due, tz)}` : ""}. Otherwise the sale is cancelled and your bidding is blocked.`,
      );
    }
    case "premium_unpaid":
      return withTitle("The buyer's premium wasn't paid in time, so the sale is cancelled and your bidding is blocked.");
    case "buyer_did_not_pay":
      return n.data.role === "admin"
        ? titled(`${car}: the buyer didn't pay the buyer's premium in time`)
        : withTitle("The buyer didn't pay the buyer's premium in time. Choose what to do next on My listings.");
    case "second_chance_offer": {
      const amount = num(n.data.amount);
      const until = str(n.data.expires_at);
      return withTitle(
        `Second chance: you can buy this car${amount !== null ? ` for ${formatEur(amount)}` : ""}. Answer on My purchases${until ? ` by ${formatDateTime(until, tz)}` : ""}.`,
      );
    }
    case "second_chance_closed":
      return withTitle(
        n.data.outcome === "declined"
          ? "The next bidder declined your offer. You can relist the car on My listings."
          : "The next bidder didn't accept and pay in time. You can relist the car on My listings.",
      );
    case "bidding_unblocked":
      return titled("Your bidding is unblocked. You can bid again.");
    case "new_message":
      return withTitle(
        n.data.from === "support"
          ? "New message from Biddr support"
          : n.data.role === "seller"
            ? "New message from the buyer"
            : "New message from the seller",
      );
    case "report_opened":
      return titled(`${car}: ${n.data.role === "seller" ? "the seller" : "the buyer"} reported a problem`);
    case "report_resolved":
      return withTitle("Biddr has reviewed the problem you reported. See the decision in your messages.");
    case "account_blocked": {
      const reason = str(n.data.reason);
      const what =
        n.data.kind === "selling" ? "You can no longer list cars" : n.data.kind === "messaging" ? "You can no longer send messages" : "Your bidding is blocked";
      return titled(`${what}${reason ? `: ${reason}` : "."}`);
    }
    case "messaging_unblocked":
      return titled("You can send messages again.");
    case "viewing_update": {
      const slot = str(n.data.slot);
      switch (n.data.status) {
        case "proposed":
          return withTitle("New viewing times proposed. Choose one in the conversation.");
        case "confirmed":
          return withTitle(`Viewing confirmed${slot ? ` for ${formatDateTime(slot, tz)}` : ""}.`);
        case "declined":
          return withTitle("The proposed viewing times were declined.");
        case "cancelled":
          return withTitle("A viewing was cancelled.");
        case "phone_shared":
          return withTitle("A phone number was shared with you for the viewing.");
        default:
          return withTitle("Update about a viewing.");
      }
    }
    case "conversation_reported":
      return titled(`${car}: a conversation was reported`);
    case "receipt_ready": {
      const number = str(n.data.number);
      return withTitle(
        n.data.receipt_type === "refund"
          ? `Your refund receipt${number ? ` ${number}` : ""} is ready.`
          : `Your receipt${number ? ` ${number}` : ""} for the buyer's premium is ready.`,
      );
    }
    case "identity_required":
      return withTitle("Your listing is approved. Verify your identity to schedule the auction.");
    case "identity_verified":
      return titled("Your identity is verified. Buyers see \"Verified seller\" on your listings.");
    case "listing_on_hold":
      return withTitle(
        n.data.retry === false
          ? "Your listing is on hold. Biddr's team is reviewing it."
          : "Your listing is on hold: something didn't match. Check the details and try again.",
      );
    case "premium_seat_paid":
      return titled(`${car} is featured on the home page, labelled "Featured", until the auction ends. Your invoice and receipt are on My listings.`);
    case "premium_seat_refunded":
      return titled(`Your premium seat for ${car} was refunded${str(n.data.reason) ? `: ${str(n.data.reason)}` : "."}`);
    case "premium_seat_available":
      return titled(`A featured place is free: you can feature ${car} now.`);
    case "listing_edited":
      return titled(`${car}: the seller changed the listing after its content was approved. Review it again.`);
    case "listing_needs_check":
      return titled(`${car}: the automated checks ${n.data.outcome === "red" ? "failed twice" : "need a look"}`);
    case "selling_unblocked":
      return titled("You can list cars again.");
    case "premium_failed":
      return titled(`${car}: the buyer's premium charge failed${str(n.data.reason) ? ` (${str(n.data.reason)})` : ""}`);
    case "history_report_rejected": {
      const reason = str(n.data.reason);
      return withTitle(
        `Your vehicle history report wasn't accepted${reason ? `: ${reason}` : ""}. Upload another report or correct the description.`,
      );
    }
    // Support (DECISIONS.md point 19).
    case "support_handover":
      return titled("A member asked to talk to the Biddr team");
    case "support_message":
      return titled("New message in a support conversation");
    case "support_reply":
      return titled("The Biddr team replied to you");
    case "business_submitted":
      return titled("A business profile was submitted for a check");
    case "business_checked":
      return titled("Your business profile is checked. Your business listings can be scheduled.");
    case "business_needs_changes": {
      const reason = str(n.data.reason);
      return titled(`Your business profile needs changes${reason ? `: ${reason}` : ""}`);
    }
    case "admin_notice": {
      const d = n.data as unknown as NoticeData;
      return titled(noticeContent(d, car).summary + (d.category && NOTICE_CATEGORIES[d.category] ? ` Reason: ${NOTICE_CATEGORIES[d.category]}.` : ""));
    }
    case "bid_cancelled":
      return titled(`Biddr cancelled your bid${typeof n.data.amount === "number" ? ` of ${formatEur(n.data.amount)}` : ""} on ${car}: ${str(n.data.reason_text) ?? "see the email for the reason"}.`);
    case "result_voided":
      return titled(`The result of ${car} was declared void: ${str(n.data.reason_text) ?? "see the email for the reason"}. No sale contract arises.`);
    case "cancellation_fee_invoiced":
      return titled(`Cancellation fee invoice for ${car}: pay ${eur(n.data.fee_eur)} within 14 days. The invoice is on My listings.`);
    case "cancellation_fee_reminder":
      return titled(`Reminder: the cancellation fee of ${eur(n.data.fee_eur)} for ${car} is still unpaid.`);
    case "cancellation_fee_overdue":
      return titled(`The cancellation fee of ${eur(n.data.fee_eur)} for ${car} is overdue. Until it is paid you can't create listings, place bids or buy paid features.`);
    case "cancellation_fee_paid":
      return titled(n.data.waived ? `The cancellation fee for ${car} was cancelled. Nothing is due.` : `The cancellation fee for ${car} is paid. Thank you.`);
    case "hold_renewal_needed":
      return withTitle(
        "We couldn't renew your card hold. Your bids stay, but you can't bid again on this car until you add a card. Open the car to do it.",
      );
    case "premium_seat_problem": {
      const cents = num(n.data.amount_cents);
      const amount = cents !== null ? ` (${formatEur(cents / 100)})` : "";
      return titled(
        n.data.failed
          ? `A premium seat payment${amount} couldn't be refunded automatically and needs you: ${str(n.data.payment_intent) ?? "see Stripe"}.`
          : `A premium seat payment${amount} was refunded automatically because the seat couldn't be given: ${str(n.data.reason) ?? "see the admin log"}`,
      );
    }
    case "chatbot_budget": {
      const spent = num(n.data.spent);
      const budget = num(n.data.budget);
      const amounts = spent !== null && budget !== null ? ` (${formatEur(spent)} of ${formatEur(budget)})` : "";
      return titled(
        n.data.percent === 100
          ? `The assistant has used this month's budget${amounts} and is turned off until next month`
          : `The assistant has used ${String(n.data.percent ?? 80)}% of this month's budget${amounts}`,
      );
    }
    // Post-auction sale (DECISIONS.md point 12a).
    case "post_auction_opened": {
      const until = str(n.data.until);
      const by = until ? ` until ${formatDateTime(until, tz)}` : " for 7 days";
      return withTitle(
        n.data.role === "seller"
          ? `Reserve not met: you can agree a sale with the highest bidder through Biddr${by}.`
          : `The reserve wasn't met, but the seller can agree a sale with you${by}. Make or answer an offer on the auction page.`,
      );
    }
    case "post_auction_turn": {
      const until = str(n.data.until);
      return withTitle(
        `The seller is offering the car to you after the auction.${until ? ` You can agree a sale until ${formatDateTime(until, tz)}.` : ""}`,
      );
    }
    case "post_auction_offer": {
      const amount = num(n.data.amount);
      const until = str(n.data.expires_at);
      const what = n.data.counter ? "A counter-offer" : "A new offer";
      const who = n.data.role === "seller" ? "from the bidder" : "from the seller";
      return withTitle(
        `${what} ${who}${amount !== null ? `: ${formatEur(amount)}` : ""}.${until ? ` Answer by ${formatDateTime(until, tz)}.` : ""}`,
      );
    }
    case "post_auction_accepted": {
      const amount = num(n.data.amount);
      const price = amount !== null ? ` for ${formatEur(amount)}` : "";
      return withTitle(
        n.data.role === "buyer"
          ? `Your offer was accepted: you bought the car after the auction${price}. The buyer's premium is charged to your card.`
          : `Your offer was accepted: the car is sold after the auction${price}.`,
      );
    }
    case "post_auction_declined":
      return withTitle(
        n.data.by === "bidder" ? "The bidder declined. You can offer the car to the next bidder, if there is one." : "The seller declined your offer. You can make another one.",
      );
    case "post_auction_expiring": {
      const until = str(n.data.expires_at);
      return withTitle(`An offer to you expires in 6 hours${until ? ` (${formatDateTime(until, tz)})` : ""}. Accept, decline or counter it.`);
    }
    case "post_auction_turn_passed":
      return withTitle("You offered the car to the next bidder. Make them an offer.");
    case "post_auction_turn_ended":
      return withTitle(
        n.data.reason === "unpaid"
          ? n.data.window_open === false
            ? "The buyer didn't pay the buyer's premium in time, so the sale lapsed. The 7 days have ended."
            : "The buyer didn't pay the buyer's premium in time, so the sale lapsed. You can offer the car to the next bidder."
          : n.data.reason === "max_offers"
            ? "No deal after 6 offers with this bidder. You can offer the car to the next bidder, if there is one."
            : "The bidder didn't answer your offer in time. You can offer the car to the next bidder, if there is one.",
      );
    case "post_auction_closed":
      return withTitle(
        n.data.reason === "withdrawn"
          ? "The listing was withdrawn, so the sale after the auction has ended."
          : n.data.reason === "relisted"
            ? "The car was listed again, so the sale after the auction has ended."
            : n.data.reason === "expired"
              ? "The 7 days to agree a sale after the auction have ended without a deal."
              : "The sale after the auction was closed by Biddr.",
      );
  }
}

/** Where a notification leads. */
export function notificationHref(n: NotificationRow): string {
  const a = n.auction_id;
  switch (n.type) {
    case "question":
    case "answer":
      return a ? `/auctions/${a}${n.comment_id ? `#comment-${n.comment_id}` : ""}` : "/account/notifications";
    case "outbid":
    case "watch_ending_soon":
    case "watch_live":
    case "auction_live":
    case "auction_ended":
    case "auction_won":
      return a ? `/auctions/${a}` : "/account/notifications";
    case "listing_approved":
    case "listing_rejected":
    case "inspection_rejected":
    case "inspection_decision_reminder":
    case "inspection_decision_expired":
    case "history_report_rejected":
    case "withdrawal_approved":
    case "withdrawal_declined":
      return "/account/listings";
    case "listing_submitted":
    case "seller_decided":
    case "make_suggested":
      return a ? `/admin/auctions/${a}` : "/admin";
    case "premium_due":
    case "premium_reminder":
    case "premium_unpaid":
    case "second_chance_offer":
      return "/account/purchases";
    case "buyer_did_not_pay":
      return n.data.role === "admin" ? "/admin/payments?status=unpaid" : "/account/listings";
    case "second_chance_closed":
      return "/account/listings";
    case "bidding_unblocked":
      return "/";
    case "new_message":
    case "report_resolved":
    case "viewing_update":
      return str(n.data.conversation_id) ? `/account/messages/${str(n.data.conversation_id)}` : "/account/messages";
    case "report_opened":
      return str(n.data.report_id) ? `/admin/reports/${str(n.data.report_id)}` : "/admin/reports";
    case "account_blocked":
      return "/account/setup";
    case "selling_unblocked":
      return "/sell";
    case "messaging_unblocked":
      return "/account/messages";
    case "identity_required":
    case "listing_on_hold":
      return a ? `/account/listings/${a}/verify` : "/account/listings";
    case "identity_verified":
      return "/account/listings";
    case "receipt_ready":
      return "/account/purchases";
    case "listing_needs_check":
      return a ? `/admin/auctions/${a}#checks` : "/admin/auctions?tab=checks";
    case "listing_edited":
      return a ? `/admin/auctions/${a}#seller-edits` : "/admin";
    case "premium_seat_paid":
    case "premium_seat_refunded":
    case "premium_seat_available":
    case "cancellation_fee_invoiced":
    case "cancellation_fee_reminder":
    case "cancellation_fee_overdue":
    case "cancellation_fee_paid":
      return "/account/listings";
    case "bid_cancelled":
    case "result_voided":
      return a ? `/auctions/${a}` : "/";
    case "admin_notice":
      return a ? `/auctions/${a}` : String(n.data.kind ?? "").startsWith("business_") ? "/account/setup#business" : "/account/setup";
    case "conversation_reported":
      return str(n.data.conversation_id) ? `/admin/messages#conversation-${str(n.data.conversation_id)}` : "/admin/messages";
    case "premium_paid":
      return n.data.role === "seller" ? "/account/listings" : "/account/purchases";
    case "premium_failed":
      return "/admin/payments";
    case "support_handover":
    case "support_message":
      return str(n.data.thread_id) ? `/admin/messages/support/${str(n.data.thread_id)}` : "/admin/messages?tab=support";
    case "support_reply":
      return str(n.data.thread_id) ? `/account/messages/support/${str(n.data.thread_id)}` : "/account/messages";
    case "premium_seat_problem":
      return "/admin/premium-seats";
    case "chatbot_budget":
      return "/admin#assistant";
    case "business_submitted":
      return str(n.data.user_id) ? `/admin/users#business-${str(n.data.user_id)}` : "/admin/users";
    case "business_checked":
    case "business_needs_changes":
      return "/account/setup#business";
    case "hold_renewal_needed":
      return a ? `/auctions/${a}` : "/account/notifications";
    case "post_auction_opened":
    case "post_auction_turn":
    case "post_auction_offer":
    case "post_auction_accepted":
    case "post_auction_declined":
    case "post_auction_expiring":
    case "post_auction_turn_passed":
    case "post_auction_turn_ended":
    case "post_auction_closed":
      return a ? `/auctions/${a}#after-auction` : "/account/listings";
  }
}

/** Defensive parse of rows from the API or Realtime (unknown types are dropped). */
export function asNotificationRows(rows: unknown): NotificationRow[] {
  if (!Array.isArray(rows)) return [];
  return rows.filter((r): r is NotificationRow => {
    if (typeof r !== "object" || r === null) return false;
    const o = r as Record<string, unknown>;
    return typeof o.id === "string" && isNotificationType(o.type) && typeof o.created_at === "string";
  }).map((r) => ({ ...r, data: typeof r.data === "object" && r.data !== null ? r.data : {} }));
}

/** "9+" above nine. */
export function badgeCount(n: number): string {
  return n > 9 ? "9+" : String(n);
}
