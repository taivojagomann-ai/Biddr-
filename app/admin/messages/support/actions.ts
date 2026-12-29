"use server";
import { revalidatePath } from "next/cache";
import { uuidString, z } from "@/lib/zod";
import { logAdminAction, requireAdmin } from "@/lib/admin";
import { teamReply } from "@/lib/support";

const replyInput = z.object({ threadId: uuidString(), body: z.string().trim().min(1, "Write a message first.").max(4000, "Keep it under 4,000 characters.") });
const statusInput = z.object({ threadId: uuidString(), status: z.enum(["open", "closed"]) });

/** An admin replies as "Biddr team"; the member gets a notification. Logged. */
export async function replyAsTeam(raw: unknown): Promise<{ ok: true } | { error: string }> {
  const ctx = await requireAdmin();
  if (!ctx) return { error: "Admins only." };
  const parsed = replyInput.safeParse(raw);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Write a message first." };
  const r = await teamReply(ctx.db, ctx.adminId, parsed.data.threadId, parsed.data.body);
  if ("ok" in r) await logAdminAction(ctx, null, "support.reply", { thread_id: parsed.data.threadId });
  revalidatePath(`/admin/messages/support/${parsed.data.threadId}`);
  revalidatePath("/admin/messages");
  return r;
}

/** Close or reopen a support conversation. Logged. */
export async function setSupportStatus(raw: unknown): Promise<{ ok: true } | { error: string }> {
  const ctx = await requireAdmin();
  if (!ctx) return { error: "Admins only." };
  const parsed = statusInput.safeParse(raw);
  if (!parsed.success) return { error: "Reload the page and try again." };
  await ctx.db.from("support_threads").update({ status: parsed.data.status }).eq("id", parsed.data.threadId);
  await logAdminAction(ctx, null, `support.${parsed.data.status === "closed" ? "close" : "reopen"}`, { thread_id: parsed.data.threadId });
  revalidatePath(`/admin/messages/support/${parsed.data.threadId}`);
  revalidatePath("/admin/messages");
  return { ok: true };
}
