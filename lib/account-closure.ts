import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { renderEmail } from "@/lib/email/layout";
import { emailConfigured, sendEmail } from "@/lib/email/send";
import { stripe } from "@/lib/stripe";
import type { ClosureBlocker } from "@/lib/account-closure-shared";

/** Buckets whose files live under "<userId>/…" (the second folder is the listing id where there is one). */
const USER_BUCKETS = ["auction-photos", "inspection-reports", "inspection-uploads", "business-uploads"] as const;

export async function closureBlockers(admin: SupabaseClient, userId: string): Promise<ClosureBlocker[]> {
  const { data, error } = await admin.rpc("account_closure_blockers", { p_user: userId });
  if (error) throw new Error(`account_closure_blockers: ${error.message}`);
  return (data ?? []) as ClosureBlocker[];
}

async function listAll(admin: SupabaseClient, bucket: string, folder: string): Promise<{ name: string; isFolder: boolean }[]> {
  const out: { name: string; isFolder: boolean }[] = [];
  for (let offset = 0; ; offset += 100) {
    const { data, error } = await admin.storage.from(bucket).list(folder, { limit: 100, offset });
    if (error || !data?.length) break;
    for (const f of data) out.push({ name: f.name, isFolder: f.id === null });
    if (data.length < 100) break;
  }
  return out;
}

/** Delete every file under `prefix` (recursively), except under the listing folders named in `keep`. */
export async function removeFolder(admin: SupabaseClient, bucket: string, prefix: string, keep: Set<string> = new Set()): Promise<void> {
  const files: string[] = [];
  const walk = async (folder: string, depth: number): Promise<void> => {
    for (const entry of await listAll(admin, bucket, folder)) {
      const path = `${folder}/${entry.name}`;
      if (entry.isFolder) {
        if (depth === 0 && keep.has(entry.name)) continue;
        await walk(path, depth + 1);
      } else {
        files.push(path);
      }
    }
  };
  await walk(prefix, 0);
  for (let i = 0; i < files.length; i += 100) {
    await admin.storage.from(bucket).remove(files.slice(i, i + 100));
  }
}

export type CloseResult = { ok: true } | { ok: false; blockers: ClosureBlocker[] } | { ok: false; error: string };

/**
 * Close an account (Terms 19). The checks and the anonymisation are one database call
 * (close_account); the files, the Stripe customer and the confirmation email follow.
 * The caller has already checked that this is the signed-in user.
 */
export async function closeAccount(admin: SupabaseClient, userId: string, email: string | null): Promise<CloseResult> {
  const blockers = await closureBlockers(admin, userId);
  if (blockers.length) return { ok: false, blockers };

  const { data: profile } = await admin.from("profiles").select("stripe_customer_id").eq("id", userId).maybeSingle<{ stripe_customer_id: string | null }>();

  const { data, error } = await admin.rpc("close_account", { p_user: userId });
  if (error) {
    const m = /account_closure_blocked: (.*)$/.exec(error.message);
    if (m) return { ok: false, blockers: (m[1] ?? "").split(",") as ClosureBlocker[] };
    return { ok: false, error: "We couldn't close your account. Try again, or contact support@biddr.org." };
  }
  const result = data as { deleted_auction_ids: string[]; retained_auction_ids: string[] };
  const retained = new Set(result.retained_auction_ids ?? []);

  // Everything below is best effort: the account is already closed, and a failure here is
  // logged for a person to finish (nothing personal remains in the database).
  const steps: [string, () => Promise<unknown>][] = [
    ...USER_BUCKETS.map((b): [string, () => Promise<unknown>] => [`files:${b}`, () => removeFolder(admin, b, userId, retained)]),
    ["stripe", async () => {
      if (profile?.stripe_customer_id) await stripe.customers.del(profile.stripe_customer_id);
    }],
    ["email", async () => {
      if (!email || !emailConfigured()) return;
      const mail = renderEmail({
        subject: "Your Biddr account has been closed",
        preview: "Your Biddr account has been closed.",
        heading: "Your account has been closed",
        paragraphs: [
          "Your Biddr account has been closed and your personal details have been removed. You can no longer sign in with this account.",
          "Records we must keep by law, such as invoices and receipts, are kept without your name. Past bids and ended listings stay on the site under an anonymous name.",
          "If you didn't ask for this, contact support@biddr.org right away. For other requests about your data, contact privacy@biddr.org.",
        ],
      });
      await sendEmail({ to: email, ...mail });
    }],
  ];
  for (const [name, run] of steps) {
    try {
      await run();
    } catch (e) {
      console.error(`[account-closure] ${name} failed for ${userId}:`, e instanceof Error ? e.message : e);
    }
  }
  return { ok: true };
}
