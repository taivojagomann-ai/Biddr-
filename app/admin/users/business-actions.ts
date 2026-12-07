"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { logAdminAction, requireAdmin } from "@/lib/admin";
import type { AdminResult } from "@/lib/admin-schemas";
import { BUSINESS_CHECKLIST } from "@/lib/business";

const checklistShape = Object.fromEntries(BUSINESS_CHECKLIST.map((c) => [c.key, z.boolean()])) as Record<string, z.ZodBoolean>;

const schema = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("checked"), userId: z.string().uuid(), checklist: z.object(checklistShape) }),
  z.object({
    decision: z.literal("needs_changes"),
    userId: z.string().uuid(),
    reason: z.string().trim().min(5, "Tell the seller what to change (at least 5 characters).").max(1000, "Keep the reason under 1000 characters."),
    checklist: z.object(checklistShape).optional(),
  }),
]);

/**
 * Admin: mark a business profile "Checked by Biddr" (every checklist item ticked) or "Needs changes"
 * (with a reason the seller sees). Logged to admin_actions; the seller is notified.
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

  if (v.decision === "checked" && !BUSINESS_CHECKLIST.every((c) => v.checklist[c.key])) {
    return { ok: false, error: "Tick every item in the checklist before marking the profile as checked." };
  }

  const now = new Date().toISOString();
  const update =
    v.decision === "checked"
      ? { status: "checked", status_reason: null, checked_at: now, checked_by: ctx.adminId, checklist: v.checklist, updated_at: now }
      : { status: "needs_changes", status_reason: v.reason, checked_at: now, checked_by: ctx.adminId, checklist: v.checklist ?? {}, updated_at: now };
  const { data, error } = await ctx.db.from("business_profiles").update(update).eq("user_id", v.userId).select("user_id, company_name");
  if (error || !data?.length) return { ok: false, error: "This business profile no longer exists. Reload the page." };

  await ctx.db.from("notifications").insert({
    user_id: v.userId,
    type: v.decision === "checked" ? "business_checked" : "business_needs_changes",
    data: v.decision === "checked" ? {} : { reason: v.reason },
  });
  await logAdminAction(ctx, null, v.decision === "checked" ? "business.checked" : "business.needs_changes", {
    user_id: v.userId,
    company_name: data[0]!.company_name,
    ...(v.decision === "needs_changes" ? { reason: v.reason } : {}),
  });
  revalidatePath("/admin/users");
  revalidatePath("/account/setup");
  revalidatePath("/account/listings");
  return { ok: true, message: v.decision === "checked" ? "Marked as checked. The seller has been told." : "Marked as needing changes. The seller has been told." };
}
