import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createRelistDraft } from "@/lib/after-sale";
import { releaseAuctionHolds } from "@/lib/holds";

/**
 * Auction integrity (Terms and Conditions section 13, migration 0049): Biddr may cancel a bid, or declare an
 * auction's result void, for the reasons below. A cancelled bid moves to `voided_bids`; a voided result sets the
 * auction to "withdrawn" and records the reason in result_void_*.
 */
export const VOID_REASONS = {
  technical_error: "a technical error affected the auction or the bidding",
  manipulation_or_fraud: "we reasonably suspect manipulation, fraud or a breach of the Terms",
  listing_error: "the listing contained a material error that affected bidding",
  legal_requirement: "the law requires it",
} as const;
export type VoidReason = keyof typeof VOID_REASONS;
export const VOID_REASON_KEYS = Object.keys(VOID_REASONS) as [VoidReason, ...VoidReason[]];

type Admin = SupabaseClient;
export type IntegrityResult<T = Record<string, never>> = ({ ok: true; message: string } & T) | { ok: false; error: string };

async function notify(admin: Admin, userId: string, type: string, auctionId: string, data: Record<string, unknown>) {
  const { error } = await admin.from("notifications").insert({ user_id: userId, type, auction_id: auctionId, data });
  if (error) console.error(`${type} notification failed`, error);
}

/** Cancels one bid on a live auction; the auction's high bid and leader are worked out again. */
export async function cancelBid(
  admin: Admin,
  args: { bidId: string; reason: VoidReason; note: string; adminId: string },
): Promise<IntegrityResult<{ auctionId: string }>> {
  const { data, error } = await admin.rpc("admin_cancel_bid", { p_bid: args.bidId, p_reason: args.reason, p_note: args.note, p_admin: args.adminId });
  if (error) {
    if (error.message === "BID_NOT_FOUND") return { ok: false, error: "This bid no longer exists. Reload the page." };
    if (error.message === "AUCTION_NOT_LIVE") return { ok: false, error: "Bids can only be cancelled while the auction is live. After it ends, declare the result void instead." };
    console.error("admin_cancel_bid failed", error);
    return { ok: false, error: "Couldn't cancel the bid. Try again." };
  }
  const r = data as { auction_id: string; bidder_id: string; amount: number; was_leading: boolean; current_bid: number | null; bid_count: number };
  const { data: auction } = await admin.from("auctions").select("is_demo").eq("id", r.auction_id).maybeSingle<{ is_demo: boolean }>();
  if (!auction?.is_demo) {
    await notify(admin, r.bidder_id, "bid_cancelled", r.auction_id, { amount: r.amount, reason: args.reason, reason_text: VOID_REASONS[args.reason], note: args.note });
  }
  const now = r.current_bid ? `The high bid is now €${r.current_bid.toLocaleString("en")}.` : "The auction has no bids now.";
  return { ok: true, auctionId: r.auction_id, message: `Bid cancelled${r.was_leading ? " (it was the high bid)" : ""}. ${now} The bidder was told.` };
}

const VOIDABLE = ["sold", "reserve_not_met"] as const;
/** Buyer payments in these states are still open and are cancelled with the result. */
const OPEN_PAYMENT = ["pending", "action_required", "failed"];

/**
 * Declares a finished auction's result void: no sale contract arises. Refused once the buyer fee has been paid
 * (that needs a refund and credit notes first, decided by hand). The seller and every bidder are told.
 */
export async function voidResult(
  admin: Admin,
  args: { auctionId: string; reason: VoidReason; note: string; adminId: string; relist: boolean },
): Promise<IntegrityResult<{ draftId?: string }>> {
  const { data: auction } = await admin
    .from("auctions")
    .select("id, status, seller_id, is_demo")
    .eq("id", args.auctionId)
    .maybeSingle<{ id: string; status: string; seller_id: string; is_demo: boolean }>();
  if (!auction) return { ok: false, error: "This auction no longer exists." };
  if (!(VOIDABLE as readonly string[]).includes(auction.status)) {
    return { ok: false, error: "Only an auction that ended with a winning bid or a high bid below the reserve can have its result declared void. A live auction can be withdrawn instead." };
  }
  const { data: payments } = await admin.from("buyer_payments").select("id, status").eq("auction_id", auction.id).returns<{ id: string; status: string }[]>();
  if ((payments ?? []).some((p) => p.status === "paid" || p.status === "refunded")) {
    return { ok: false, error: "The buyer has already paid the buyer fee for this sale. Refund it in Payments first (the credit note is issued there), then declare the result void." };
  }

  const now = new Date().toISOString();
  const { data: changed, error } = await admin
    .from("auctions")
    .update({ status: "withdrawn", result_voided_at: now, result_void_reason: args.reason, result_void_note: args.note })
    .eq("id", auction.id)
    .in("status", [...VOIDABLE])
    .select("id");
  if (error || !changed?.length) return { ok: false, error: "The auction changed in the meantime. Reload the page." };

  const open = (payments ?? []).filter((p) => OPEN_PAYMENT.includes(p.status)).map((p) => p.id);
  if (open.length) await admin.from("buyer_payments").update({ status: "cancelled" }).in("id", open);
  await admin.from("second_chance_offers").update({ status: "expired" }).eq("auction_id", auction.id).in("status", ["pending", "accepted"]);
  const holds = await releaseAuctionHolds(admin, auction.id);

  let draftId: string | undefined;
  if (args.relist) {
    const r = await createRelistDraft(admin, auction.id);
    if (r.ok) draftId = r.draftId;
  }

  if (!auction.is_demo) {
    const { data: bidders } = await admin.from("bids").select("bidder_id").eq("auction_id", auction.id).returns<{ bidder_id: string }[]>();
    const people = new Set([auction.seller_id, ...(bidders ?? []).map((b) => b.bidder_id)]);
    const data = { reason: args.reason, reason_text: VOID_REASONS[args.reason], note: args.note };
    for (const id of Array.from(people)) await notify(admin, id, "result_voided", auction.id, data);
  }

  const holdNote = holds.failed ? " Some card holds couldn't be released right now; the release job retries them." : "";
  const relistNote = args.relist ? (draftId ? " A new draft was created from this listing." : " A new draft couldn't be created (the car may already be listed again).") : "";
  return { ok: true, draftId, message: `Result declared void. No sale contract arises; everyone affected was told.${holdNote}${relistNote}` };
}
