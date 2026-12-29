"use server";
import { redirect } from "next/navigation";
import { z } from "@/lib/zod";
import { closeAccount } from "@/lib/account-closure";
import type { ClosureBlocker } from "@/lib/account-closure-shared";
import { getAdminSupabase, getServerSupabase } from "@/lib/supabase/server";

export type CloseAccountState = { error?: string; blockers?: ClosureBlocker[] };

const schema = z.object({ confirm: z.string().trim().min(1, "Type your username to confirm.") });

/** Terms 19: the signed-in user closes their own account. */
export async function closeMyAccount(_prev: CloseAccountState, formData: FormData): Promise<CloseAccountState> {
  const supabase = getServerSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Your session has expired. Sign in again." };

  const parsed = schema.safeParse({ confirm: formData.get("confirm") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Type your username to confirm." };

  const admin = getAdminSupabase();
  const { data: profile } = await admin.from("profiles").select("username").eq("id", user.id).maybeSingle<{ username: string | null }>();
  if (!profile?.username || profile.username.toLowerCase() !== parsed.data.confirm.toLowerCase()) {
    return { error: "That isn't your username. Type it exactly to confirm." };
  }

  const result = await closeAccount(admin, user.id, user.email ?? null);
  if (!result.ok) return "blockers" in result ? { blockers: result.blockers } : { error: result.error };

  await supabase.auth.signOut().catch(() => undefined);
  redirect("/account-closed");
}
