"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { logAdminAction, requireAdmin } from "@/lib/admin";
import type { AdminResult } from "@/lib/admin-schemas";
import { cancelBid, voidResult } from "@/lib/integrity";
import { VOID_REASON_KEYS } from "@/lib/integrity-shared";

const NOT_ALLOWED: AdminResult = { ok: false, error: "You don't have access to do this. Sign in as an admin." };
const note = z.string().trim().min(3, "Write at least 3 characters.").max(1000, "Keep it under 1,000 characters.");
const reason = z.enum(VOID_REASON_KEYS, { errorMap: () => ({ message: "Choose a reason." }) });

function failed(error: z.ZodError): AdminResult {
  const first = error.issues[0];
  return { ok: false, error: first?.message ?? "Check the form.", fieldErrors: { [String(first?.path[0] ?? "")]: first?.message ?? "" } };
}

/** Terms section 13: cancel one bid on a live auction, with a reason (logged; the bidder is told). */
export async function cancelBidAction(input: unknown): Promise<AdminResult> {
  const ctx = await requireAdmin();
  if (!ctx) return NOT_ALLOWED;
  const parsed = z.object({ bidId: z.string().uuid(), reason, note }).safeParse(input);
  if (!parsed.success) return failed(parsed.error);
  const r = await cancelBid(ctx.db, { ...parsed.data, adminId: ctx.adminId });
  if (!r.ok) return r;
  await logAdminAction(ctx, r.auctionId, "bid.cancel", { bid_id: parsed.data.bidId, reason: parsed.data.reason, note: parsed.data.note });
  revalidatePath(`/admin/auctions/${r.auctionId}`);
  revalidatePath(`/auctions/${r.auctionId}`);
  return { ok: true, message: r.message };
}

/** Terms section 13: declare a finished auction's result void (logged; seller and bidders are told). */
export async function voidResultAction(input: unknown): Promise<AdminResult> {
  const ctx = await requireAdmin();
  if (!ctx) return NOT_ALLOWED;
  const parsed = z.object({ auctionId: z.string().uuid(), reason, note, relist: z.boolean() }).safeParse(input);
  if (!parsed.success) return failed(parsed.error);
  const r = await voidResult(ctx.db, { ...parsed.data, adminId: ctx.adminId });
  if (!r.ok) return r;
  await logAdminAction(ctx, parsed.data.auctionId, "result.void", { reason: parsed.data.reason, note: parsed.data.note, relisted: Boolean(r.draftId) });
  revalidatePath(`/admin/auctions/${parsed.data.auctionId}`);
  revalidatePath(`/auctions/${parsed.data.auctionId}`);
  revalidatePath("/admin");
  return { ok: true, message: r.message };
}
