"use server";
import { revalidatePath } from "next/cache";
import { uuidString, z } from "@/lib/zod";
import { logAdminAction, requireAdmin } from "@/lib/admin";
import { noticeRefine, noticeShape, type AdminResult } from "@/lib/admin-schemas";
import { BUSINESS_CHECKLIST } from "@/lib/business";
import { BUSINESS_NOTICE_DAYS, NOTICE_CATEGORIES } from "@/lib/notice-shared";
import { sendNotice } from "@/lib/notices";

const checklistShape = Object.fromEntries(BUSINESS_CHECKLIST.map((c) => [c.key, z.boolean()])) as Record<string, z.ZodBoolean>;
const userId = uuidString();

/** Reasons that allow ending a business account at once, without the 30 days' notice (Terms: the law requires it, or a repeated or serious breach). */
const IMMEDIATE_TERMINATION_CATEGORIES = ["legal_requirement", "breach_of_terms", "manipulation_or_fraud"];

const schema = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("checked"), userId, checklist: z.object(checklistShape) }),
  // Rejecting a profile that is not checked yet: immediate, with a statement of reasons (no 30 days' notice).
  z.object({ decision: z.literal("needs_changes"), userId, checklist: z.object(checklistShape).optional(), ...noticeShape }),
  // Temporary suspension: immediate, with a statement of reasons (no 30 days' notice).
  z.object({ decision: z.literal("suspend"), userId, ...noticeShape }),
  // Ending an existing checked account: 30 days' notice, or at once for the exceptions in the Terms.
  z.object({ decision: z.literal("terminate"), userId, immediate: z.boolean(), ...noticeShape }),
]);

/**
 * Admin: decide on a business profile. "checked" (every checklist item ticked; also lifts a suspension),
 * "needs_changes" (rejects a new profile), "suspend" and "terminate". Every decision except "checked" is
 * a statement of reasons: category + message, logged to admin_actions and sent to the seller by notification and email.
 * Business Sellers get 30 days' notice only when an existing checked account is terminated (Terms 3).
 */
export async function decideBusinessProfile(input: unknown): Promise<AdminResult> {
  const ctx = await requireAdmin();
  if (!ctx) return { ok: false, error: "You don't have access to do this. Sign in as an admin." };
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, error: issue?.message ?? "Check the form.", fieldErrors: issue ? { [String(issue.path[0])]: issue.message } : {} };
  }
  const v = parsed.data;
  if (v.decision !== "checked") {
    const refined = z.object({ category: z.string(), note: z.string() }).superRefine(noticeRefine).safeParse(v);
    if (!refined.success) return { ok: false, error: refined.error.issues[0]?.message ?? "Check the form.", fieldErrors: { note: refined.error.issues[0]?.message ?? "" } };
  }

  if (v.decision === "checked" && !BUSINESS_CHECKLIST.every((c) => v.checklist[c.key])) {
    return { ok: false, error: "Tick every item in the checklist before marking the profile as checked." };
  }

  const { data: current } = await ctx.db
    .from("business_profiles")
    .select("user_id, company_name, status")
    .eq("user_id", v.userId)
    .maybeSingle<{ user_id: string; company_name: string; status: string }>();
  if (!current) return { ok: false, error: "This business profile no longer exists. Reload the page." };

  const now = new Date().toISOString();
  let update: Record<string, unknown>;
  let message: string;
  let action: string;
  let details: Record<string, unknown> = {};

  if (v.decision === "checked") {
    update = { status: "checked", status_reason: null, checked_at: now, checked_by: ctx.adminId, checklist: v.checklist, updated_at: now, suspended_at: null, terminates_at: null, terminated_at: null };
    message = "Marked as checked. The seller has been told.";
    action = "business.checked";
  } else {
    const reasonText = v.note || NOTICE_CATEGORIES[v.category];
    details = { category: v.category, reason: v.note || null };
    if (v.decision === "needs_changes") {
      update = { status: "needs_changes", status_reason: reasonText, checked_at: now, checked_by: ctx.adminId, checklist: v.checklist ?? {}, updated_at: now };
      message = "Marked as needing changes. The seller has been told, with your reason.";
      action = "business.needs_changes";
    } else if (v.decision === "suspend") {
      if (current.status !== "checked") return { ok: false, error: "Only a checked business account can be suspended. Reload the page." };
      update = { status: "suspended", status_reason: reasonText, suspended_at: now, updated_at: now };
      message = "Suspended with immediate effect. The seller has been told, with your reason.";
      action = "business.suspended";
    } else {
      if (current.status !== "checked" && current.status !== "suspended") {
        return { ok: false, error: "Only an existing checked business account can be terminated. Reload the page." };
      }
      if (v.immediate && !IMMEDIATE_TERMINATION_CATEGORIES.includes(v.category)) {
        return { ok: false, error: "Ending an account at once needs the reason “Legal requirement”, “Breach of the terms” or “Manipulation or fraud”. Otherwise give 30 days' notice." };
      }
      const endsAt = new Date(Date.now() + BUSINESS_NOTICE_DAYS * 24 * 60 * 60 * 1000).toISOString();
      update = v.immediate
        ? { status: "terminated", status_reason: reasonText, terminated_at: now, terminates_at: null, updated_at: now }
        : { status_reason: reasonText, terminates_at: endsAt, updated_at: now };
      details = { ...details, immediate: v.immediate, ...(v.immediate ? {} : { terminates_at: endsAt }) };
      message = v.immediate
        ? "Account ended with immediate effect. The seller has been told, with your reason."
        : `${BUSINESS_NOTICE_DAYS} days' notice given. The account ends ${endsAt.slice(0, 10)} unless you reverse it by marking the profile as checked. The seller has been told.`;
      action = "business.terminated";
    }
  }

  const { data, error } = await ctx.db.from("business_profiles").update(update).eq("user_id", v.userId).select("user_id, company_name");
  if (error || !data?.length) return { ok: false, error: "This business profile no longer exists. Reload the page." };

  if (v.decision === "checked") {
    await ctx.db.from("notifications").insert({ user_id: v.userId, type: "business_checked", data: {} });
  } else if (v.decision === "needs_changes") {
    await ctx.db.from("notifications").insert({
      user_id: v.userId,
      type: "business_needs_changes",
      data: { reason: v.note || null, category: v.category, category_text: NOTICE_CATEGORIES[v.category] },
    });
  } else if (v.decision === "suspend") {
    await sendNotice(ctx.db, v.userId, null, { kind: "business_suspended", category: v.category, note: v.note || undefined, audience: "subject" });
  } else {
    await sendNotice(ctx.db, v.userId, null, {
      kind: "business_terminated",
      category: v.category,
      note: v.note || undefined,
      audience: "subject",
      immediate: v.immediate,
      ends_at: v.immediate ? now : (update.terminates_at as string),
    });
  }
  await logAdminAction(ctx, null, action, { user_id: v.userId, company_name: data[0]!.company_name, ...details });
  revalidatePath("/admin/users");
  revalidatePath("/account/setup");
  revalidatePath("/account/listings");
  return { ok: true, message };
}
