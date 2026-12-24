import "server-only";
import { emailConfigured, sendEmail } from "@/lib/email/send";
import { failedTries, ipKey, recordFailure } from "@/lib/prelaunch-server";
import { GENERAL_EMAIL } from "@/lib/site";
import { getAdminSupabase } from "@/lib/supabase/server";
import { MAX_SIGNUPS_PER_HOUR } from "@/lib/launch-signup";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The visitor, as a salted hash of the IP address (never the address). Kept apart from the password tries on /test. */
export const signupKey = (headers: Headers) => `signup:${ipKey(headers)}`;

/** True once this visitor has used up the attempts of the last hour. Uses the same small table as the /test password tries. */
export function tooManySignups(key: string): Promise<boolean> {
  return failedTries(key).then((n) => n >= MAX_SIGNUPS_PER_HOUR);
}

export const recordSignupAttempt = recordFailure;

/** Stores the address. "new" for a first time, "known" when it was already on the list; throws if the database fails. */
export async function storeSignup(email: string): Promise<"new" | "known"> {
  const { error } = await getAdminSupabase().from("launch_signups").insert({ email });
  if (!error) return "new";
  if (error.code === "23505") return "known";
  throw new Error(error.message);
}

/** One email to the owner. Nothing goes to the visitor. A failure here never fails the signup (the address is stored). */
export async function notifyOwner(email: string, at = new Date()): Promise<void> {
  if (!emailConfigured()) return;
  const when = at.toISOString().replace("T", " ").slice(0, 19) + " UTC";
  await sendEmail({
    to: GENERAL_EMAIL,
    subject: "New launch list signup",
    text: `New launch list signup\n\nEmail: ${email}\nTime: ${when}\n`,
    html: `<p><strong>New launch list signup</strong></p><p>Email: ${esc(email)}<br>Time: ${esc(when)}</p>`,
  });
}
