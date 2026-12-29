"use server";
import { revalidatePath } from "next/cache";
import { uuidString, z } from "@/lib/zod";
import { logAdminAction, requireAdmin } from "@/lib/admin";
import type { AdminResult } from "@/lib/admin-schemas";
import { renderEmail } from "@/lib/email/layout";
import { emailConfigured, sendEmail } from "@/lib/email/send";
import { LISTING_REPORT_DECISION_LABELS, type ListingReportRow } from "@/lib/listing-reports";
import { siteUrl } from "@/lib/site";
import { sendNotice } from "@/lib/notices";

const Input = z.object({
  reportId: uuidString(),
  decision: z.enum(["no_action", "listing_removed", "listing_restricted", "other_action"]),
  note: z.string().trim().min(3, "Write at least 3 characters.").max(1000, "Keep it under 1,000 characters."),
});

/** Records the decision on a listing report and emails the reporter (Terms section 14). */
export async function resolveListingReport(input: unknown): Promise<AdminResult> {
  const ctx = await requireAdmin();
  if (!ctx) return { ok: false, error: "You don't have access to do this. Sign in as an admin." };
  const parsed = Input.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { ok: false, error: first?.message ?? "Check the form.", fieldErrors: { [String(first?.path[0] ?? "")]: first?.message ?? "" } };
  }
  const v = parsed.data;
  const { data: report } = await ctx.db.from("listing_reports").select("*").eq("id", v.reportId).maybeSingle<ListingReportRow>();
  if (!report) return { ok: false, error: "This report no longer exists." };
  if (report.status !== "open") return { ok: false, error: "This report is already resolved. Reload the page." };

  const now = new Date().toISOString();
  const { data: updated, error } = await ctx.db
    .from("listing_reports")
    .update({ status: "resolved", decision: v.decision, decision_note: v.note, decided_by: ctx.adminId, decided_at: now })
    .eq("id", v.reportId)
    .eq("status", "open")
    .select("id");
  if (error || !updated?.length) return { ok: false, error: "Couldn't save. Reload the page and try again." };
  await logAdminAction(ctx, report.auction_id, "listing_report.resolve", { report_id: v.reportId, decision: v.decision, note: v.note });

  // A signed-in reporter also gets it in their notifications (the email below is the formal reply).
  if (report.reporter_id) {
    await sendNotice(ctx.db, report.reporter_id, report.auction_id, {
      kind: "listing_report_decision",
      audience: "bidder",
      decision_text: LISTING_REPORT_DECISION_LABELS[v.decision],
      note: v.note,
    });
  }

  let informed = false;
  if (emailConfigured()) {
    const { data: auction } = await ctx.db.from("auctions").select("title").eq("id", report.auction_id).maybeSingle<{ title: string }>();
    const mail = renderEmail({
      subject: `Our decision on your report about ${auction?.title ?? "a listing"}`,
      preview: LISTING_REPORT_DECISION_LABELS[v.decision],
      heading: "We reviewed your report",
      paragraphs: [
        `Thank you for reporting ${auction?.title ?? "a listing"}.`,
        `Our decision: ${LISTING_REPORT_DECISION_LABELS[v.decision]}.`,
        v.note,
        "If you disagree, reply to this email or write to support@biddr.org.",
      ],
      button: { label: "Open the listing", href: `${siteUrl()}/auctions/${report.auction_id}` },
    });
    try {
      await sendEmail({ to: report.reporter_email, ...mail });
      informed = true;
      await ctx.db.from("listing_reports").update({ reporter_informed_at: new Date().toISOString() }).eq("id", v.reportId);
    } catch (e) {
      console.error("listing report decision email failed", e);
    }
  }
  revalidatePath("/admin/listing-reports");
  return {
    ok: true,
    message: informed ? "Decision saved and the reporter was emailed." : "Decision saved. The email to the reporter wasn't sent (email isn't set up or failed): write to them yourself.",
  };
}
