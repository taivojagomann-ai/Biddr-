"use server";
import { revalidatePath } from "next/cache";
import { uuidString, z } from "@/lib/zod";
import { logAdminAction, requireAdmin } from "@/lib/admin";
import type { AdminResult } from "@/lib/admin-schemas";
import { cancelDraft, issueFeeInvoice, markFeePaid, openCase, waiveFee } from "@/lib/cancellation";
import { getAdminSupabase } from "@/lib/supabase/server";

const NOT_ALLOWED: AdminResult = { ok: false, error: "You can't do this." };
const id = uuidString();
const note = z.string().trim().min(3, "Write at least 3 characters.").max(500, "Keep it under 500 characters.");

type Guarded<T> = { ctx: NonNullable<Awaited<ReturnType<typeof requireAdmin>>>; data: T } | { result: AdminResult };

async function guard<S extends z.ZodTypeAny>(schema: S, input: unknown): Promise<Guarded<z.output<S>>> {
  const ctx = await requireAdmin();
  if (!ctx) return { result: NOT_ALLOWED };
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const field = String(first?.path[0] ?? "");
    return { result: { ok: false, error: first?.message ?? "Check the form.", fieldErrors: field ? { [field]: first?.message ?? "" } : undefined } as AdminResult };
  }
  return { ctx, data: parsed.data as z.output<S> };
}

function done(auctionId: string | null, message: string): AdminResult {
  revalidatePath("/admin/cancellations");
  revalidatePath("/account/listings");
  return { ok: true, message };
}

/** Opens a case by hand, for example a seller who refused to complete the sale. */
export async function openCancellationCase(input: unknown): Promise<AdminResult> {
  const g = await guard(z.object({ auctionId: id, reason: z.enum(["withdrawn_active", "refused_to_sell", "other"]), note: note.optional().or(z.literal("")) }), input);
  if ("result" in g) return g.result;
  const r = await openCase(g.ctx.db, { auctionId: g.data.auctionId, reason: g.data.reason, adminId: g.ctx.adminId, note: g.data.note || null });
  if (!r.ok) return { ok: false, error: r.error };
  await logAdminAction(g.ctx, g.data.auctionId, "cancellation.open", { case_id: r.case.id, reason: g.data.reason, fee_eur: r.case.fee_eur });
  return done(g.data.auctionId, `Draft opened: ${r.case.fee_eur} EUR. Issue the invoice when you're ready.`);
}

export async function issueCancellationInvoice(input: unknown): Promise<AdminResult> {
  const g = await guard(z.object({ caseId: id }), input);
  if ("result" in g) return g.result;
  const r = await issueFeeInvoice(g.ctx.db, g.data.caseId, g.ctx.adminId);
  if (!r.ok) return { ok: false, error: r.error };
  await logAdminAction(g.ctx, null, "cancellation.invoice", { case_id: g.data.caseId, invoice: r.invoice.number });
  return done(null, `Invoice ${r.invoice.number} issued. The seller has 14 days to pay and was told.`);
}

export async function markCancellationPaid(input: unknown): Promise<AdminResult> {
  const g = await guard(z.object({ caseId: id, reference: z.string().trim().max(120).optional().or(z.literal("")) }), input);
  if ("result" in g) return g.result;
  const r = await markFeePaid(g.ctx.db, g.data.caseId, g.ctx.adminId, g.data.reference ?? "");
  if (!r.ok) return { ok: false, error: r.error };
  await logAdminAction(g.ctx, null, "cancellation.paid", { case_id: g.data.caseId, reference: g.data.reference || null });
  return done(null, "Marked as paid. Any block from this fee ends now.");
}

export async function waiveCancellationFee(input: unknown): Promise<AdminResult> {
  const g = await guard(z.object({ caseId: id, kind: z.enum(["outside_control", "buyer_failed", "biddr_consent_no_fee", "other"]), note }), input);
  if ("result" in g) return g.result;
  const r = await waiveFee(g.ctx.db, g.data.caseId, g.ctx.adminId, { kind: g.data.kind, note: g.data.note });
  if (!r.ok) return { ok: false, error: r.error };
  await logAdminAction(g.ctx, null, "cancellation.waive", { case_id: g.data.caseId, exception: g.data.kind, note: g.data.note });
  return done(null, "No fee is payable. The reason is recorded; an issued invoice was cancelled with a credit note.");
}

export async function cancelCancellationDraft(input: unknown): Promise<AdminResult> {
  const g = await guard(z.object({ caseId: id }), input);
  if ("result" in g) return g.result;
  const r = await cancelDraft(g.ctx.db, g.data.caseId, g.ctx.adminId);
  if (!r.ok) return { ok: false, error: r.error };
  await logAdminAction(g.ctx, null, "cancellation.cancel_draft", { case_id: g.data.caseId });
  return done(null, "Draft removed.");
}

/** VAT on the fee: the country the car is in (default), or one fixed percent. Logged. */
export async function saveCancellationVat(input: unknown): Promise<AdminResult> {
  const g = await guard(z.object({ mode: z.enum(["car_country", "fixed"]), percent: z.coerce.number().min(0, "Enter 0 to 99.").max(99, "Enter 0 to 99.") }), input);
  if ("result" in g) return g.result;
  const db = getAdminSupabase();
  const { error } = await db.from("site_settings").upsert([
    { key: "cancellation_fee_vat_mode", value: g.data.mode },
    { key: "cancellation_fee_vat_percent", value: g.data.percent },
  ]);
  if (error) return { ok: false, error: "Couldn't save. Try again." };
  await logAdminAction(g.ctx, null, "cancellation.vat_settings", { mode: g.data.mode, percent: g.data.percent });
  return done(null, "VAT setting saved. It applies to invoices issued from now on.");
}
