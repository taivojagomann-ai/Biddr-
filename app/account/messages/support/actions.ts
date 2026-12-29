"use server";
import { revalidatePath } from "next/cache";
import { uuidString, z } from "@/lib/zod";
import { memberReply } from "@/lib/support";
import { getAdminSupabase, getServerSupabase } from "@/lib/supabase/server";

const input = z.object({ threadId: uuidString(), body: z.string().trim().min(1, "Write a message first.").max(4000, "Keep it under 4,000 characters.") });

/** A member's reply to the Biddr team in their support conversation. */
export async function replyToTeam(raw: unknown): Promise<{ ok: true } | { error: string }> {
  const {
    data: { user },
  } = await getServerSupabase().auth.getUser();
  if (!user) return { error: "Your session has expired. Sign in again." };
  const parsed = input.safeParse(raw);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Write a message first." };
  const r = await memberReply(getAdminSupabase(), user.id, parsed.data.threadId, parsed.data.body);
  revalidatePath(`/account/messages/support/${parsed.data.threadId}`);
  revalidatePath("/account/messages");
  return r;
}
