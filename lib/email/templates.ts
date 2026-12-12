import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { partyContact, CONTACT_NOTE } from "@/lib/contacts";
import { formatEur } from "@/lib/format";
import { ensureCreditNote, ensureInvoice, invoiceFileName } from "@/lib/invoice/issue";
import { renderInvoicePdf } from "@/lib/invoice/pdf";
import { ensureReceipt, receiptPdf, type ReceiptRow } from "@/lib/receipts/issue";
import { SELLER_PAYMENT_DAYS } from "@/lib/settlement-constants";
import type { BuyerPaymentRow } from "@/lib/settlement";
import { siteUrl } from "@/lib/site";
import { formatDateTime, formatDate } from "@/lib/zoned-time";
import { renderEmail, type EmailContent } from "./layout";
import { notificationCopy } from "@/lib/notifications";
import { noticeContent, noticeParagraphs, type NoticeCategory, type NoticeData } from "@/lib/notice-shared";
import { POST_AUCTION_RULE } from "@/lib/post-auction-shared";
import type { NotificationRow } from "@/lib/types";

/** Post-auction sale emails (DECISIONS.md point 12a): subject and heading; the text is the bell's. */
const POST_AUCTION_EMAILS: Record<string, { subject: (car: string) => string; heading: string; rule?: boolean }> = {
  post_auction_opened: { subject: (car) => `Reserve not met: you can still agree a sale for ${car}`, heading: "You can still agree a sale", rule: true },
  post_auction_turn: { subject: (car) => `The seller is offering ${car} to you`, heading: "The seller is offering the car to you", rule: true },
  post_auction_offer: { subject: (car) => `New offer for ${car}`, heading: "You have a new offer" },
  post_auction_accepted: { subject: (car) => `Sold after the auction: ${car}`, heading: "Sale agreed" },
  post_auction_declined: { subject: (car) => `Offer declined: ${car}`, heading: "Offer declined" },
  post_auction_expiring: { subject: (car) => `An offer for ${car} expires in 6 hours`, heading: "An offer expires soon" },
  post_auction_turn_ended: { subject: (car) => `The bidder's turn has ended: ${car}`, heading: "The bidder's turn has ended" },
  post_auction_closed: { subject: (car) => `No sale after the auction: ${car}`, heading: "The sale after the auction has ended" },
};
const POST_AUCTION_EMAIL_TYPES = Object.keys(POST_AUCTION_EMAILS);

/** Time zones for dates in emails: the recipient's country (DECISIONS.md point 7: the reader's own zone). */
const COUNTRY_TZ: Record<string, string> = {
  AT: "Europe/Vienna", BE: "Europe/Brussels", BG: "Europe/Sofia", HR: "Europe/Zagreb", CY: "Asia/Nicosia",
  CZ: "Europe/Prague", DK: "Europe/Copenhagen", EE: "Europe/Tallinn", FI: "Europe/Helsinki", FR: "Europe/Paris",
  DE: "Europe/Berlin", GR: "Europe/Athens", HU: "Europe/Budapest", IE: "Europe/Dublin", IT: "Europe/Rome",
  LV: "Europe/Riga", LT: "Europe/Vilnius", LU: "Europe/Luxembourg", MT: "Europe/Malta", NL: "Europe/Amsterdam",
  PL: "Europe/Warsaw", PT: "Europe/Lisbon", RO: "Europe/Bucharest", SK: "Europe/Bratislava", SI: "Europe/Ljubljana",
  ES: "Europe/Madrid", SE: "Europe/Stockholm",
};
export const timeZoneFor = (country: string | null | undefined) => COUNTRY_TZ[(country ?? "").toUpperCase()] ?? "Europe/Tallinn";

/** Notification types that are emailed (same rule as notification_is_emailed() in 0028). */
export function isEmailed(type: string, data: Record<string, unknown>): boolean {
  switch (type) {
    case "auction_won":
    case "premium_due":
    case "premium_reminder":
    case "premium_paid":
    case "premium_unpaid":
    case "second_chance_offer":
    case "hold_renewal_needed":
    case "cancellation_fee_invoiced":
    case "cancellation_fee_reminder":
    case "cancellation_fee_overdue":
    case "cancellation_fee_paid":
    case "bid_cancelled":
    case "result_voided":
    case "account_blocked":
    case "business_needs_changes":
      return true;
    case "admin_notice":
      // The reporter of a listing report gets their own email from resolveListingReport.
      return data.kind !== "listing_report_decision";
    case "receipt_ready":
      // A payment receipt goes with the "premium paid" email; refund receipts get their own.
      return data.receipt_type === "refund";
    case "auction_ended":
      return data.status === "sold";
    case "post_auction_opened":
    case "post_auction_turn":
    case "post_auction_offer":
    case "post_auction_accepted":
    case "post_auction_declined":
    case "post_auction_expiring":
    case "post_auction_turn_ended":
    case "post_auction_closed":
      return true;
    case "buyer_did_not_pay":
      return data.role === "seller";
    default:
      return false;
  }
}
export const EMAIL_TYPES = [
  "auction_won", "auction_ended", "premium_due", "premium_reminder", "premium_paid", "premium_unpaid", "buyer_did_not_pay",
  "second_chance_offer", "receipt_ready", "hold_renewal_needed",
  "cancellation_fee_invoiced", "cancellation_fee_reminder", "cancellation_fee_overdue", "cancellation_fee_paid",
  "bid_cancelled", "result_voided", "admin_notice", "account_blocked", "business_needs_changes",
  ...POST_AUCTION_EMAIL_TYPES,
];

export interface EmailNotification {
  id: string;
  user_id: string;
  type: string;
  auction_id: string | null;
  data: Record<string, unknown>;
  created_at: string;
}

export interface BuiltEmail {
  subject: string;
  html: string;
  text: string;
  attachments?: { filename: string; content: Buffer; contentType: string }[];
}

const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && v !== "" && !Number.isNaN(Number(v)) ? Number(v) : null);
const str = (v: unknown) => (typeof v === "string" && v ? v : null);

/** The email for one notification, or null if this notification isn't emailed. */
export async function buildEmail(admin: SupabaseClient, n: EmailNotification, country: string | null): Promise<BuiltEmail | null> {
  if (!isEmailed(n.type, n.data)) return null;
  const tz = timeZoneFor(country);
  const eur = (v: unknown) => (typeof v === "number" ? formatEur(v) : "the fee");
  const when = (iso: string) => formatDateTime(iso, tz);
  const day = (iso: string) => formatDate(iso, tz);
  const base = siteUrl();
  const { data: auction } = n.auction_id
    ? await admin.from("auctions").select("title, current_bid").eq("id", n.auction_id).maybeSingle<{ title: string; current_bid: number | null }>()
    : { data: null };
  const car = auction?.title ?? "your car";
  const purchases = { label: "Open My purchases", href: `${base}/account/purchases` };
  const listings = { label: "Open My listings", href: `${base}/account/listings` };

  // The sale's payment row, for premium amounts, dates and contacts.
  const payment = async (role: "winner" | "seller") => {
    if (!n.auction_id) return null;
    const { data } = await admin
      .from("buyer_payments")
      .select("*")
      .eq("auction_id", n.auction_id)
      .eq(role === "winner" ? "winner_id" : "seller_id", n.user_id)
      .order("created_at", { ascending: false })
      .limit(1)
      .returns<BuyerPaymentRow[]>();
    return data?.[0] ?? null;
  };

  let content: EmailContent;
  let attachments: BuiltEmail["attachments"];
  switch (n.type) {
    case "auction_won": {
      const bid = num(n.data.final_bid) ?? auction?.current_bid ?? null;
      const p = await payment("winner");
      content = {
        subject: `You won ${car}`,
        preview: "Next: the buyer's premium is charged to your card.",
        heading: `You won ${car}${bid ? ` for ${formatEur(bid)}` : ""}`,
        paragraphs: [
          `Biddr is now charging the buyer's premium${p ? ` of ${formatEur(p.premium_amount)}` : ""} to your card. It is taken from your card hold; if the hold can't be used, the same card is charged.`,
          "Once it's paid, you'll get the seller's contact details to arrange the payment for the car and the handover. You pay the car itself directly to the seller.",
        ],
        button: purchases,
      };
      break;
    }
    case "auction_ended": {
      const bid = num(n.data.final_bid) ?? auction?.current_bid ?? null;
      content = {
        subject: `Your ${car} sold${bid ? ` for ${formatEur(bid)}` : ""}`,
        preview: "Waiting for the buyer to pay the buyer's premium.",
        heading: `Your ${car} sold${bid ? ` for ${formatEur(bid)}` : ""}`,
        paragraphs: [
          "Now the buyer pays Biddr's buyer's premium. Once it's paid, you'll get their contact details to arrange the payment for the car and the handover.",
        ],
        button: listings,
      };
      break;
    }
    case "bid_cancelled": {
      content = {
        subject: `Your bid on ${car} was cancelled`,
        preview: str(n.data.reason_text) ?? "Biddr cancelled your bid.",
        heading: "Biddr cancelled your bid",
        paragraphs: [
          `Under section 13 of the Terms and Conditions, we cancelled your bid${typeof n.data.amount === "number" ? ` of ${formatEur(n.data.amount)}` : ""} on ${car}.`,
          `Reason: ${str(n.data.reason_text) ?? "see below"}.`,
          ...(str(n.data.note) ? [str(n.data.note) as string] : []),
          "The auction goes on. Your card hold stays in place until the auction ends and is then released unless you have another bid. If you think this is a mistake, write to support@biddr.org.",
        ],
        button: { label: "Open the car", href: `${base}/auctions/${n.auction_id}` },
      };
      break;
    }
    case "admin_notice":
    case "account_blocked":
    case "business_needs_changes": {
      // One statement-of-reasons template (lib/notice-shared.ts) for every notice about a decision.
      const d: NoticeData =
        n.type === "admin_notice"
          ? (n.data as unknown as NoticeData)
          : n.type === "account_blocked"
            ? { kind: n.data.kind === "selling" ? "block_selling" : n.data.kind === "messaging" ? "block_messaging" : "block_bidding", category: (str(n.data.category) as NoticeCategory | null), note: str(n.data.reason) }
            : { kind: "business_rejected", category: (str(n.data.category) as NoticeCategory | null), note: str(n.data.reason) };
      const c = noticeContent(d, car);
      content = {
        subject: c.heading + (n.auction_id ? `: ${car}` : ""),
        preview: c.summary,
        heading: c.heading,
        paragraphs: noticeParagraphs(d, car),
        button: n.auction_id ? { label: "Open the car", href: `${base}/auctions/${n.auction_id}` } : { label: "Open your profile", href: `${base}/account/setup` },
      };
      break;
    }
    case "result_voided": {
      content = {
        subject: `The result of ${car} was declared void`,
        preview: "No sale contract arises.",
        heading: "The result of this auction is void",
        paragraphs: [
          `Under section 13 of the Terms and Conditions, we declared the result of ${car} void.`,
          `Reason: ${str(n.data.reason_text) ?? "see below"}.`,
          ...(str(n.data.note) ? [str(n.data.note) as string] : []),
          "No sale contract arises from a voided result, and no buyer fee is payable. Card holds are released. Where possible, we will run the auction again. If you think this is a mistake, write to support@biddr.org.",
        ],
        button: { label: "Open the car", href: `${base}/auctions/${n.auction_id}` },
      };
      break;
    }
    case "cancellation_fee_invoiced":
    case "cancellation_fee_reminder":
    case "cancellation_fee_overdue":
    case "cancellation_fee_paid": {
      const fee = eur(n.data.fee_eur);
      const due = str(n.data.due_at);
      const waived = n.data.waived === true;
      const t = n.type;
      content = {
        subject:
          t === "cancellation_fee_invoiced" ? `Cancellation fee invoice for ${car}`
          : t === "cancellation_fee_reminder" ? `Reminder: cancellation fee for ${car}`
          : t === "cancellation_fee_overdue" ? `Overdue: cancellation fee for ${car}`
          : waived ? `No cancellation fee for ${car}` : `Cancellation fee paid for ${car}`,
        preview: waived ? "Nothing is due." : `${fee}${due ? `, due ${when(due)}` : ""}`,
        heading:
          t === "cancellation_fee_invoiced" ? "Your cancellation fee invoice"
          : t === "cancellation_fee_reminder" ? "Your cancellation fee is still unpaid"
          : t === "cancellation_fee_overdue" ? "Your cancellation fee is overdue"
          : waived ? "No cancellation fee is due" : "Your cancellation fee is paid",
        paragraphs:
          t === "cancellation_fee_paid"
            ? [waived ? `We cancelled the cancellation fee for ${car}. Nothing is due, and you can list and bid again.` : `We received your payment of ${fee} for ${car}. Thank you. You can list and bid again.`]
            : [
                `Under section 5.6 of the Terms and Conditions, a cancellation fee of ${fee} applies to ${car}.`,
                `${t === "cancellation_fee_invoiced" ? "The invoice is on My listings. Please pay it" : "Please pay the invoice"} within 14 days of the invoice date${due ? `, that is by ${when(due)}` : ""}.`,
                ...(t === "cancellation_fee_overdue"
                  ? ["Until it is paid, you can't create or schedule listings, place bids or buy paid features. Your account, messages and ongoing sales stay open."]
                  : []),
                "If you think this is a mistake, reply to this email or contact support.",
              ],
        button: listings,
      };
      break;
    }
    case "hold_renewal_needed": {
      const lapses = str(n.data.lapses_at);
      content = {
        subject: `Add a card to keep bidding on ${car}`,
        preview: "We couldn't renew your card hold.",
        heading: "We couldn't renew your card hold",
        paragraphs: [
          `The card hold for your bids on ${car} is about to lapse${lapses ? ` (${when(lapses)})` : ""} and your bank didn't let us renew it.`,
          "Your bids stay as they are. To bid again, open the car and add a card; we then place the hold again.",
          "If you win without a valid hold, the buyer's premium is charged to your saved card instead. If that doesn't work, section 10 of the Bidding Terms applies.",
        ],
        button: { label: "Open the car", href: `${base}/auctions/${n.auction_id}` },
      };
      break;
    }
    case "premium_due":
    case "premium_reminder": {
      const due = str(n.data.due_at);
      const declined = n.data.reason === "failed";
      const reminder = n.type === "premium_reminder";
      if (n.data.add_card && !reminder) {
        content = {
          subject: `Add a card to complete your purchase of ${car}`,
          preview: due ? `Please pay by ${when(due)}.` : "Please complete the payment.",
          heading: "Add a card to complete your purchase",
          paragraphs: [
            `You agreed to buy ${car} after the auction. To make the sale final, add a card and pay the buyer's premium on My purchases${due ? ` by ${when(due)}` : ""}.`,
            "If it isn't paid by then, the sale lapses and the seller may offer the car to the next bidder.",
          ],
          button: { label: "Complete payment", href: `${base}/account/purchases` },
        };
        break;
      }
      content = {
        subject: reminder ? `Reminder: pay the buyer's premium for ${car}` : declined ? `Your card was declined for ${car}` : `Please confirm the payment for ${car}`,
        preview: due ? `Please pay by ${when(due)}.` : "Please complete the payment.",
        heading: reminder ? "Your payment is still needed" : declined ? "Your card was declined" : "Your bank needs you to confirm the payment",
        paragraphs: [
          `Please complete the payment of the buyer's premium for ${car} on My purchases${due ? ` by ${when(due)}` : ""}.`,
          "If it isn't paid by then, the sale is cancelled, what was taken from your card hold isn't refunded, and your bidding is blocked.",
        ],
        button: { label: "Complete payment", href: `${base}/account/purchases` },
      };
      break;
    }
    case "premium_paid": {
      const seller = n.data.role === "seller";
      const p = await payment(seller ? "seller" : "winner");
      if (!p) return null;
      const other = await partyContact(admin, seller ? p.winner_id : p.seller_id);
      const { data: conv } = await admin.from("conversations").select("id").eq("buyer_payment_id", p.id).maybeSingle<{ id: string }>();
      const payBy = p.paid_at ? day(new Date(Date.parse(p.paid_at) + SELLER_PAYMENT_DAYS * 86_400_000).toISOString()) : null;
      const details = [
        { label: seller ? "Buyer" : "Seller", value: other.fullName ?? "Not given" },
        { label: "Phone", value: other.phone ?? "Not given" },
        { label: "Email", value: other.email ?? "Not given" },
      ];
      const message = conv ? { label: seller ? "Message the buyer" : "Message the seller", href: `${base}/account/messages/${conv.id}` } : seller ? listings : purchases;
      if (seller) {
        content = {
          subject: `The buyer of ${car} paid: their contact details`,
          preview: "Arrange the payment for the car and the handover.",
          heading: "The buyer paid the buyer's premium",
          paragraphs: [
            `Here are the buyer's contact details for ${car}. ${CONTACT_NOTE}`,
            `${payBy ? `They have until ${payBy} to pay you for the car. ` : ""}Mark the sale completed on My listings once you've received the payment and handed over the car.`,
          ],
          details,
          button: message,
        };
      } else {
        content = {
          subject: `Buyer's premium paid: ${car}`,
          preview: "Your invoice, your receipt and the seller's contact details.",
          heading: "Thanks, the buyer's premium is paid",
          paragraphs: [
            `The buyer's premium of ${formatEur(p.premium_amount)} for ${car} is paid. Your invoice and receipt are attached.`,
            `Here are the seller's contact details. ${CONTACT_NOTE}${payBy ? ` Please pay the seller for the car by ${payBy}.` : ""}`,
          ],
          details,
          button: message,
        };
        // Both documents in one email: the invoice for the whole premium, and the receipt
        // for its payment (issued now if it isn't yet: the premium is paid).
        attachments = [];
        const invoice = await ensureInvoice(admin, p.id).catch(() => null);
        if (invoice) {
          const pdf = await renderInvoicePdf(invoice, { testMode: !process.env.STRIPE_SECRET_KEY?.startsWith("sk_live_") });
          attachments.push({ filename: invoiceFileName(invoice), content: Buffer.from(pdf), contentType: "application/pdf" });
        }
        const receipt = await ensureReceipt(admin, p.id).catch(() => null);
        if (receipt) attachments.push(await receiptPdf(admin, receipt));
      }
      break;
    }
    case "premium_unpaid": {
      const kept = num(n.data.kept) ?? 0;
      content = {
        subject: `Your purchase of ${car} was cancelled`,
        preview: "The buyer's premium wasn't paid in time.",
        heading: "The sale was cancelled",
        paragraphs: [
          `The buyer's premium for ${car} wasn't paid in time, so the sale is cancelled${kept > 0 ? ` and the ${formatEur(kept)} taken from your card hold isn't refunded` : ""}.`,
          "Your bidding is blocked. Contact Biddr if you think this is a mistake.",
        ],
        button: purchases,
      };
      break;
    }
    case "buyer_did_not_pay":
      content = {
        subject: `The buyer of ${car} didn't pay`,
        preview: "Offer the car to the next bidder, or relist it.",
        heading: "The buyer didn't pay",
        paragraphs: [
          `The buyer's premium for ${car} wasn't paid in time, so the sale is cancelled and the buyer can no longer bid.`,
          "On My listings you can offer the car to the next bidder at their highest bid, or relist it.",
        ],
        button: listings,
      };
      break;
    case "second_chance_offer": {
      const amount = num(n.data.amount);
      const until = str(n.data.expires_at);
      const { data: offer } = n.auction_id
        ? await admin
            .from("second_chance_offers")
            .select("premium_amount")
            .eq("auction_id", n.auction_id)
            .eq("bidder_id", n.user_id)
            .maybeSingle<{ premium_amount: number }>()
        : { data: null };
      content = {
        subject: `Second chance: buy ${car}${amount ? ` for ${formatEur(amount)}` : ""}`,
        preview: until ? `Answer by ${when(until)}.` : "The seller offers you the car.",
        heading: "The car can be yours",
        paragraphs: [
          `The winner didn't pay, so the seller offers you ${car} at your highest bid${amount ? ` of ${formatEur(amount)}` : ""}.`,
          `${offer ? `The buyer's premium is ${formatEur(offer.premium_amount)}, paid to Biddr when you accept. ` : ""}Accept and pay on My purchases${until ? ` by ${when(until)}` : ""}. Accepting is binding.`,
        ],
        button: { label: "See the offer", href: `${base}/account/purchases` },
      };
      break;
    }
    case "receipt_ready": {
      // A refund: the refund receipt, and the credit note when the whole premium was refunded.
      const id = str(n.data.receipt_id);
      const { data: receipt } = id ? await admin.from("receipts").select("*").eq("id", id).maybeSingle<ReceiptRow>() : { data: null };
      if (!receipt || receipt.buyer_id !== n.user_id || receipt.type !== "refund") return null;
      const amount = formatEur(receipt.amount / 100);
      const creditNote = await ensureCreditNote(admin, receipt.buyer_payment_id).catch(() => null);
      content = {
        subject: `Refund receipt ${receipt.number}: ${car}`,
        preview: `${amount} refunded to your card.`,
        heading: "Your refund",
        paragraphs: [
          `We've refunded ${amount} of the buyer's premium for ${car} to your card. It can take 5–10 days to appear.`,
          creditNote ? "Your refund receipt and the credit note for your invoice are attached." : "Your refund receipt is attached.",
          "You can also open them on My purchases.",
        ],
        button: purchases,
      };
      attachments = [await receiptPdf(admin, receipt)];
      if (creditNote) {
        const pdf = await renderInvoicePdf(creditNote, { testMode: !process.env.STRIPE_SECRET_KEY?.startsWith("sk_live_") });
        attachments.push({ filename: invoiceFileName(creditNote), content: Buffer.from(pdf), contentType: "application/pdf" });
      }
      break;
    }
    default: {
      const post = POST_AUCTION_EMAILS[n.type];
      if (!post) return null;
      const row = { ...n, comment_id: null, actor_id: null, read_at: null, auction: { title: car } } as unknown as NotificationRow;
      const text = notificationCopy(row, tz).text;
      content = {
        subject: post.subject(car),
        preview: text,
        heading: post.heading,
        paragraphs: [`${car}: ${text}`, ...(post.rule ? [POST_AUCTION_RULE] : [])],
        button: { label: "Open the auction", href: `${base}/auctions/${n.auction_id}#after-auction` },
      };
    }
  }
  return { ...renderEmail(content), attachments };
}
