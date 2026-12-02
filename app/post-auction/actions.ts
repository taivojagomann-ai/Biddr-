"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { postAuctionError } from "@/lib/post-auction";
import { settleBuyerPayment } from "@/lib/settlement";
import { getAdminSupabase, getServerSupabase } from "@/lib/supabase/server";

/**
 * Post-auction sale actions (DECISIONS.md point 12a). Each runs a 0039 function with the
 * member's own session, so the database checks who they are, whose turn it is, the window,
 * the price rules, one open offer and the offer limit.
 */
export type PostAuctionResult = { ok: true; message: string } | { ok: false; error: string };

const auctionInput = z.object({ auctionId: z.string().uuid() });
const offerInput = z.object({
  auctionId: z.string().uuid(),
  amount: z.coerce.number().int("Enter whole euros.").positive("Enter an amount.").max(100_000_000, "Enter a smaller amount."),
});
const acceptInput = z.object({ offerId: z.string().uuid(), auctionId: z.string().uuid() });

function refresh(auctionId: string) {
  revalidatePath(`/auctions/${auctionId}`);
  revalidatePath("/account/listings");
  revalidatePath("/account/purchases");
}

async function session() {
  const supabase = getServerSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user ? supabase : null;
}

/** A new offer, or a counter when the other side's offer is open (it replaces it). */
export async function makePostAuctionOffer(raw: unknown): Promise<PostAuctionResult> {
  const db = await session();
  if (!db) return { ok: false, error: "Your session has expired. Sign in again." };
  const parsed = offerInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Enter an amount in whole euros." };
  const { error } = await db.rpc("post_auction_offer", { p_auction_id: parsed.data.auctionId, p_amount: parsed.data.amount });
  if (error) return { ok: false, error: postAuctionError(error.message, error.details) };
  refresh(parsed.data.auctionId);
  return { ok: true, message: `Offer of €${parsed.data.amount.toLocaleString("en-IE")} sent.` };
}

/** Accept: binding for both sides. The buyer's premium is charged straight away. */
export async function acceptPostAuctionOffer(raw: unknown): Promise<PostAuctionResult> {
  const db = await session();
  if (!db) return { ok: false, error: "Your session has expired. Sign in again." };
  const parsed = acceptInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "This offer no longer exists. Reload the page." };
  const { data: paymentId, error } = await db.rpc("post_auction_accept", { p_offer_id: parsed.data.offerId });
  if (error) return { ok: false, error: postAuctionError(error.message, error.details) };
  // The database also asks the settlement job to run; this charges right away when it can.
  if (typeof paymentId === "string") {
    await settleBuyerPayment(getAdminSupabase(), paymentId).catch((e) => console.error("post-auction: settlement failed", e));
  }
  refresh(parsed.data.auctionId);
  return { ok: true, message: "Accepted. The car is sold after the auction." };
}

/** The bidder in turn declines the car; the seller declines the bidder's open offer. */
export async function declinePostAuction(raw: unknown): Promise<PostAuctionResult> {
  const db = await session();
  if (!db) return { ok: false, error: "Your session has expired. Sign in again." };
  const parsed = auctionInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Reload the page and try again." };
  const { error } = await db.rpc("post_auction_decline", { p_auction_id: parsed.data.auctionId });
  if (error) return { ok: false, error: postAuctionError(error.message, error.details) };
  refresh(parsed.data.auctionId);
  return { ok: true, message: "Declined." };
}

/** The seller offers the car to the next eligible bidder. */
export async function offerToNextPostAuctionBidder(raw: unknown): Promise<PostAuctionResult> {
  const db = await session();
  if (!db) return { ok: false, error: "Your session has expired. Sign in again." };
  const parsed = auctionInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Reload the page and try again." };
  const { error } = await db.rpc("post_auction_next_bidder", { p_auction_id: parsed.data.auctionId });
  if (error) return { ok: false, error: postAuctionError(error.message, error.details) };
  refresh(parsed.data.auctionId);
  return { ok: true, message: "It's now the next bidder's turn. Make them an offer." };
}
