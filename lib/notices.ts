import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NOTICE_CATEGORIES, type NoticeData } from "@/lib/notice-shared";

type Admin = SupabaseClient;

/** An admin_notice notification (the email goes out with it). Not sent for demo listings. */
export async function sendNotice(admin: Admin, userId: string, auctionId: string | null, data: NoticeData): Promise<void> {
  const { error } = await admin.from("notifications").insert({
    user_id: userId,
    type: "admin_notice",
    auction_id: auctionId,
    data: { ...data, category_text: data.category ? NOTICE_CATEGORIES[data.category] : (data.category_text ?? null) },
  });
  if (error) console.error("admin_notice failed", error);
}

/** The seller and every bidder of an auction (bids that were cancelled count too: they were bidders). */
export async function auctionParties(admin: Admin, auctionId: string): Promise<{ sellerId: string; bidderIds: string[]; isDemo: boolean } | null> {
  const { data: a } = await admin.from("auctions").select("seller_id, is_demo").eq("id", auctionId).maybeSingle<{ seller_id: string; is_demo: boolean }>();
  if (!a) return null;
  const [{ data: bids }, { data: voided }] = await Promise.all([
    admin.from("bids").select("bidder_id").eq("auction_id", auctionId).returns<{ bidder_id: string }[]>(),
    admin.from("voided_bids").select("bidder_id").eq("auction_id", auctionId).returns<{ bidder_id: string }[]>(),
  ]);
  const ids = new Set([...(bids ?? []), ...(voided ?? [])].map((b) => b.bidder_id));
  ids.delete(a.seller_id);
  return { sellerId: a.seller_id, bidderIds: Array.from(ids), isDemo: a.is_demo };
}

/** Tells the seller (as the subject of the decision) and every bidder (informed) about a change to an auction. */
export async function noticeAuctionParties(admin: Admin, auctionId: string, data: Omit<NoticeData, "audience">, opts: { skipSeller?: boolean } = {}): Promise<void> {
  const p = await auctionParties(admin, auctionId);
  if (!p || p.isDemo) return;
  if (!opts.skipSeller) await sendNotice(admin, p.sellerId, auctionId, { ...data, audience: "subject" });
  for (const id of p.bidderIds) await sendNotice(admin, id, auctionId, { ...data, audience: "bidder" });
}
