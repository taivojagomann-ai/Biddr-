import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { COMPANY, COMPANY_BANK } from "@/lib/company";
import { partyContact } from "@/lib/contacts";
import { formatEur } from "@/lib/format";
import { issueInvoiceRow, type InvoiceRow } from "@/lib/invoice/issue";
import { splitVat, vatRateFor } from "@/lib/invoice/vat";

/**
 * Seller cancellation fee (Terms and Conditions section 5.6, DECISIONS.md point 22).
 * An admin opens a case (the fee is worked out by the database), issues the invoice (14 days
 * to pay), marks it paid, or waives it with an exception. Nothing is charged to a card.
 */
export type CaseStatus = "draft" | "invoiced" | "paid" | "waived" | "cancelled";
export type CaseReason = "withdrawn_active" | "refused_to_sell" | "other";
export type ExceptionKind = "outside_control" | "buyer_failed" | "biddr_consent_no_fee" | "other";

export interface CancellationCase {
  id: string;
  seller_id: string;
  auction_id: string;
  reason: CaseReason;
  status: CaseStatus;
  basis_bid_eur: number | null;
  fee_eur: number;
  note: string | null;
  invoice_id: string | null;
  invoiced_at: string | null;
  due_at: string | null;
  reminder_sent_at: string | null;
  overdue_at: string | null;
  paid_at: string | null;
  payment_reference: string | null;
  created_by: string | null;
  created_at: string;
}

export const REASON_LABELS: Record<CaseReason, string> = {
  withdrawn_active: "Withdrew an active auction",
  refused_to_sell: "Didn't complete the sale to the winning buyer",
  other: "Other",
};
export const EXCEPTION_LABELS: Record<ExceptionKind, string> = {
  outside_control: "Outside the seller's control (for example theft or serious damage), with evidence",
  buyer_failed: "The winning buyer didn't complete the purchase",
  biddr_consent_no_fee: "Biddr confirmed in writing that no fee is payable",
  other: "Other reason",
};

/** The invoice is due this many days after its date (Terms 5.6); the reminder goes after 7, the overdue notice after 15. */
export const FEE_DUE_DAYS = 14;
export const FEE_REMINDER_DAY = 7;
export const FEE_OVERDUE_DAY = 15;
const DAY_MS = 24 * 3_600_000;

type Admin = SupabaseClient;

async function event(admin: Admin, caseId: string, kind: string, actorId: string | null, details: Record<string, unknown> = {}) {
  const { error } = await admin.from("cancellation_events").insert({ case_id: caseId, kind, actor_id: actorId, details });
  if (error) console.error("cancellation_events insert failed", kind, error);
}

async function notify(admin: Admin, c: CancellationCase, type: string, data: Record<string, unknown>) {
  const { error } = await admin.from("notifications").insert({ user_id: c.seller_id, type, auction_id: c.auction_id, data: { case_id: c.id, fee_eur: c.fee_eur, ...data } });
  if (error) console.error("cancellation notification failed", type, error);
}

/** Opens a draft case for an auction: the seller, the reason and the fee (from the database). */
export async function openCase(
  admin: Admin,
  args: { auctionId: string; reason: CaseReason; adminId: string | null; note?: string | null },
): Promise<{ ok: true; case: CancellationCase } | { ok: false; error: string }> {
  const { data: auction } = await admin.from("auctions").select("id, seller_id, is_demo").eq("id", args.auctionId).maybeSingle<{ id: string; seller_id: string; is_demo: boolean }>();
  if (!auction) return { ok: false, error: "This auction no longer exists." };
  if (auction.is_demo) return { ok: false, error: "Demo listings have no cancellation fee." };
  const { data: existing } = await admin.from("cancellation_cases").select("id, status").eq("auction_id", args.auctionId).neq("status", "cancelled").maybeSingle<{ id: string; status: string }>();
  if (existing) return { ok: false, error: "This auction already has a cancellation case." };
  const { data: calc, error: calcError } = await admin.rpc("cancellation_fee_for", { p_auction: args.auctionId });
  const fee = (calc as { basis_bid: number | null; fee: number } | null) ?? null;
  if (calcError || !fee) return { ok: false, error: "Couldn't work out the fee. Try again." };
  const { data, error } = await admin
    .from("cancellation_cases")
    .insert({
      seller_id: auction.seller_id,
      auction_id: auction.id,
      reason: args.reason,
      basis_bid_eur: fee.basis_bid,
      fee_eur: fee.fee,
      note: args.note?.trim() || null,
      created_by: args.adminId,
    })
    .select("*")
    .single<CancellationCase>();
  if (error || !data) return { ok: false, error: "Couldn't open the case. Try again." };
  await event(admin, data.id, "opened", args.adminId, { reason: args.reason, fee_eur: fee.fee, basis_bid_eur: fee.basis_bid });
  return { ok: true, case: data };
}

/** The VAT rate for the fee: the country the car is in (as for the buyer fee), or the fixed rate an admin set. */
export async function feeVat(admin: Admin, carCountry: string | null | undefined): Promise<{ country: string; rate: number; mode: "car_country" | "fixed" }> {
  const { data } = await admin.from("site_settings").select("key, value").in("key", ["cancellation_fee_vat_mode", "cancellation_fee_vat_percent"]).returns<{ key: string; value: unknown }[]>();
  const settings = new Map((data ?? []).map((r) => [r.key, r.value]));
  if (settings.get("cancellation_fee_vat_mode") === "fixed") {
    const percent = Number(settings.get("cancellation_fee_vat_percent"));
    return { country: COMPANY_COUNTRY_CODE, rate: Number.isFinite(percent) && percent >= 0 && percent < 100 ? percent : 0, mode: "fixed" };
  }
  return { ...vatRateFor(carCountry), mode: "car_country" };
}
const COMPANY_COUNTRY_CODE = "EE";

/** VAT included in a fee (euros), for showing before an invoice exists. */
export async function feeVatPreview(admin: Admin, feeEur: number, carCountry: string | null | undefined) {
  const vat = await feeVat(admin, carCountry);
  const { netCents, vatCents } = splitVat(feeEur * 100, vat.rate);
  return { ...vat, netEur: netCents / 100, vatEur: vatCents / 100 };
}

const BASIS = "Seller cancellation fee under section 5.6 of the Terms and Conditions: the buyer fee on the final or highest bid, at least €350 (€350 when there were no bids)";

async function loadCase(admin: Admin, caseId: string): Promise<CancellationCase | null> {
  const { data } = await admin.from("cancellation_cases").select("*").eq("id", caseId).maybeSingle<CancellationCase>();
  return data ?? null;
}

/** Issues the invoice (14 days to pay) and tells the seller. Only for a draft. */
export async function issueFeeInvoice(admin: Admin, caseId: string, adminId: string): Promise<{ ok: true; invoice: InvoiceRow } | { ok: false; error: string }> {
  const c = await loadCase(admin, caseId);
  if (!c) return { ok: false, error: "This case no longer exists." };
  if (c.status !== "draft") return { ok: false, error: "The invoice has already been issued, or the case is closed." };
  const [{ data: auction }, seller] = await Promise.all([
    admin.from("auctions").select("title, location_country").eq("id", c.auction_id).maybeSingle<{ title: string; location_country: string | null }>(),
    partyContact(admin, c.seller_id),
  ]);
  const vat = await feeVat(admin, auction?.location_country);
  const now = new Date();
  const dueAt = new Date(now.getTime() + FEE_DUE_DAYS * DAY_MS);
  const invoice = await issueInvoiceRow(admin, {
    kind: "invoice",
    payment: { id: c.id, auction_id: c.auction_id, winner_id: c.seller_id },
    creditedId: null,
    totalCents: c.fee_eur * 100,
    vat,
    details: {
      issuer: { ...COMPANY, addressLines: [...COMPANY.addressLines] },
      buyer: { name: seller.fullName ?? "Biddr member", email: seller.email },
      line: {
        description: `Seller cancellation fee: ${auction?.title ?? "car"}`,
        winningBid: null,
        basis: c.basis_bid_eur ? `${BASIS}. Bid the fee is based on: ${formatEur(c.basis_bid_eur)}` : BASIS,
        carCountry: vat.country,
      },
      payments: [],
      paidAt: null,
      product: "cancellation_fee",
      dueAt: dueAt.toISOString(),
      payTo: { accountHolder: COMPANY_BANK.accountHolder, iban: COMPANY_BANK.iban },
    },
  });
  const { error } = await admin
    .from("cancellation_cases")
    .update({ status: "invoiced", invoice_id: invoice.id, invoiced_at: invoice.issued_at, due_at: dueAt.toISOString(), updated_at: now.toISOString() })
    .eq("id", c.id)
    .eq("status", "draft");
  if (error) return { ok: false, error: "The invoice was issued but the case couldn't be updated. Reload and check." };
  await event(admin, c.id, "invoiced", adminId, { invoice: invoice.number, due_at: dueAt.toISOString(), vat_rate: vat.rate });
  await notify(admin, c, "cancellation_fee_invoiced", { invoice_id: invoice.id, invoice_number: invoice.number, due_at: dueAt.toISOString(), title: auction?.title ?? null });
  return { ok: true, invoice };
}

/** An admin saw the payment arrive. */
export async function markFeePaid(admin: Admin, caseId: string, adminId: string, reference: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const c = await loadCase(admin, caseId);
  if (!c) return { ok: false, error: "This case no longer exists." };
  if (c.status !== "invoiced") return { ok: false, error: "Only an invoiced fee can be marked as paid." };
  const paidAt = new Date().toISOString();
  const { error } = await admin
    .from("cancellation_cases")
    .update({ status: "paid", paid_at: paidAt, payment_reference: reference.trim() || null, updated_at: paidAt })
    .eq("id", c.id)
    .eq("status", "invoiced");
  if (error) return { ok: false, error: "Couldn't save. Try again." };
  await event(admin, c.id, "paid", adminId, { reference: reference.trim() || null });
  await notify(admin, c, "cancellation_fee_paid", {});
  return { ok: true };
}

/**
 * No fee is payable (Terms 5.6): records the exception and its reason. An invoice that was already
 * issued is cancelled with a credit note (an invoice can't be changed).
 */
export async function waiveFee(
  admin: Admin,
  caseId: string,
  adminId: string,
  exception: { kind: ExceptionKind; note: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const c = await loadCase(admin, caseId);
  if (!c) return { ok: false, error: "This case no longer exists." };
  if (c.status !== "draft" && c.status !== "invoiced") return { ok: false, error: "Only an open fee can be waived." };
  if (!exception.note.trim()) return { ok: false, error: "Write the reason." };
  if (c.status === "invoiced" && c.invoice_id) {
    const { data: invoice } = await admin.from("invoices").select("*").eq("id", c.invoice_id).maybeSingle<InvoiceRow>();
    if (invoice) {
      await issueInvoiceRow(admin, {
        kind: "credit_note",
        payment: { id: c.id, auction_id: c.auction_id, winner_id: c.seller_id },
        creditedId: invoice.id,
        totalCents: -invoice.total_cents,
        vat: { country: invoice.vat_country, rate: Number(invoice.vat_rate) },
        details: { ...invoice.details, payments: [], paidAt: null, credits: { number: invoice.number, issuedAt: invoice.issued_at } },
      });
    }
  }
  const { error: exError } = await admin.from("cancellation_exceptions").upsert({ case_id: c.id, kind: exception.kind, note: exception.note.trim(), decided_by: adminId }, { onConflict: "case_id" });
  if (exError) return { ok: false, error: "Couldn't save the exception. Try again." };
  const now = new Date().toISOString();
  const { error } = await admin.from("cancellation_cases").update({ status: "waived", updated_at: now }).eq("id", c.id).in("status", ["draft", "invoiced"]);
  if (error) return { ok: false, error: "Couldn't save. Try again." };
  await event(admin, c.id, "waived", adminId, { exception: exception.kind, note: exception.note.trim() });
  if (c.status === "invoiced") await notify(admin, c, "cancellation_fee_paid", { waived: true });
  return { ok: true };
}

/** Drops a draft that shouldn't have been opened. */
export async function cancelDraft(admin: Admin, caseId: string, adminId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const c = await loadCase(admin, caseId);
  if (!c) return { ok: false, error: "This case no longer exists." };
  if (c.status !== "draft") return { ok: false, error: "Only a draft can be cancelled. Waive an issued fee instead." };
  const { error } = await admin.from("cancellation_cases").update({ status: "cancelled", updated_at: new Date().toISOString() }).eq("id", c.id).eq("status", "draft");
  if (error) return { ok: false, error: "Couldn't save. Try again." };
  await event(admin, c.id, "cancelled", adminId);
  return { ok: true };
}

/**
 * The daily job: a reminder 7 days after the invoice, and an overdue notice from day 15 (the fee was due
 * on day 14; from then the seller can't create listings or bid until it is paid). Each is sent once.
 */
export async function processCases(admin: Admin, now = new Date()): Promise<{ reminders: number; overdue: number }> {
  const { data } = await admin.from("cancellation_cases").select("*").eq("status", "invoiced").not("invoiced_at", "is", null).limit(500).returns<CancellationCase[]>();
  let reminders = 0;
  let overdue = 0;
  for (const c of data ?? []) {
    const age = (now.getTime() - Date.parse(c.invoiced_at!)) / DAY_MS;
    if (age >= FEE_OVERDUE_DAY && !c.overdue_at) {
      const { error } = await admin.from("cancellation_cases").update({ overdue_at: now.toISOString() }).eq("id", c.id).is("overdue_at", null);
      if (!error) {
        await event(admin, c.id, "overdue", null, {});
        await notify(admin, c, "cancellation_fee_overdue", { due_at: c.due_at, invoice_id: c.invoice_id });
        overdue += 1;
      }
    } else if (age >= FEE_REMINDER_DAY && !c.reminder_sent_at && !c.overdue_at) {
      const { error } = await admin.from("cancellation_cases").update({ reminder_sent_at: now.toISOString() }).eq("id", c.id).is("reminder_sent_at", null);
      if (!error) {
        await event(admin, c.id, "reminder_sent", null, {});
        await notify(admin, c, "cancellation_fee_reminder", { due_at: c.due_at, invoice_id: c.invoice_id });
        reminders += 1;
      }
    }
  }
  return { reminders, overdue };
}

/** Is this member blocked by an unpaid overdue fee? (Same rule as the database's seller_fee_blocked.) */
export async function isFeeBlocked(admin: Admin, userId: string): Promise<boolean> {
  const { data } = await admin.rpc("seller_fee_blocked", { p_user: userId });
  return data === true;
}

export const FEE_BLOCKED_MESSAGE =
  "You have an unpaid seller cancellation fee. Until it is paid, you can't create listings, place bids or buy paid features. Your account, messages and ongoing sales stay open.";
