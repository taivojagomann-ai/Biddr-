"use server";
import { revalidatePath } from "next/cache";
import { z } from "@/lib/zod";
import { logAdminAction, requireAdmin } from "@/lib/admin";
import type { AdminResult } from "@/lib/admin-schemas";
import { renderEmail } from "@/lib/email/layout";
import { emailConfigured, sendEmail } from "@/lib/email/send";

const NOT_ALLOWED: AdminResult = { ok: false, error: "You don't have access to do this. Sign in as an admin." };
const NOTICE_DAYS = 15; // Terms and Conditions section 18
const DOC_LABEL = { terms: "Terms and Conditions", bidding: "Bidding Terms", privacy: "Privacy Policy" } as const;

const publishSchema = z.object({
  doc: z.enum(["terms", "bidding", "privacy"]),
  /** "now": applies at once (the first publication, or a change that needs no notice). "notice": applies after 15 days, with an email to members. */
  mode: z.enum(["now", "notice"]),
});

/**
 * Records that a new text of a legal document has been published. The text itself lives in the
 * code (content/legal); this marks when it applies, so members are asked to accept it again.
 */
export async function publishLegalDocument(input: unknown): Promise<AdminResult> {
  const ctx = await requireAdmin();
  if (!ctx) return NOT_ALLOWED;
  const parsed = publishSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Choose a document and when it applies." };
  const { doc, mode } = parsed.data;
  const effective = mode === "now" ? new Date() : new Date(Date.now() + NOTICE_DAYS * 24 * 60 * 60 * 1000);

  const { data: row, error } = await ctx.db
    .from("legal_documents")
    .insert({ doc, effective_at: effective.toISOString(), published_by: ctx.adminId })
    .select("id")
    .single<{ id: string }>();
  if (error || !row) return { ok: false, error: "Couldn't save this. Try again." };
  await logAdminAction(ctx, null, "legal_published", { doc, mode, document_id: row.id, effective_at: effective.toISOString() });

  let note = "";
  if (mode === "notice") {
    if (!emailConfigured()) {
      note = " Email is not set up, so no notice was sent. Tell members another way.";
    } else {
      const sent = await sendNotice(ctx.db, doc, effective);
      await ctx.db.from("legal_documents").update({ notice_sent_at: new Date().toISOString() }).eq("id", row.id);
      note = ` Notice sent to ${sent} members.`;
    }
  }
  revalidatePath("/admin/legal");
  return { ok: true, message: `${DOC_LABEL[doc]} published. It applies from ${effective.toISOString().slice(0, 10)}.${note}` };
}

async function sendNotice(db: NonNullable<Awaited<ReturnType<typeof requireAdmin>>>["db"], doc: keyof typeof DOC_LABEL, effective: Date): Promise<number> {
  const mail = renderEmail({
    subject: `Changes to the Biddr ${DOC_LABEL[doc]}`,
    preview: `The ${DOC_LABEL[doc]} change on ${effective.toISOString().slice(0, 10)}.`,
    heading: `We're updating the ${DOC_LABEL[doc]}`,
    paragraphs: [
      `The new ${DOC_LABEL[doc]} apply from ${effective.toISOString().slice(0, 10)}. You can read them on the website now.`,
      "If you don't agree, you can stop using Biddr before that date. Otherwise we'll ask you to accept them the next time you visit.",
    ],
  });
  let sent = 0;
  for (let page = 1; ; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 200 });
    if (error || !data?.users.length) break;
    for (const u of data.users) {
      if (!u.email) continue;
      try {
        await sendEmail({ to: u.email, ...mail });
        sent++;
      } catch {
        // One failed address must not stop the rest.
      }
    }
    if (data.users.length < 200) break;
  }
  return sent;
}
