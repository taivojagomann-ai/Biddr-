import { NextResponse } from "next/server";
import { normalizeEmail } from "@/lib/launch-signup";
import { notifyOwner, recordSignupAttempt, signupKey, storeSignup, tooManySignups } from "@/lib/launch-signup-server";
import { prelaunchOn } from "@/lib/prelaunch";

export const dynamic = "force-dynamic";

/**
 * The launch list form on the Coming soon page (DECISIONS.md point 44). Reachable without the preview cookie (the only
 * API route besides Stripe and the scheduled jobs), and only while the gate is on. The honeypot field "website" is
 * hidden from people: a bot that fills it gets the same "thanks" and nothing is stored. 5 tries per visitor per hour.
 */
export async function POST(request: Request) {
  if (!prelaunchOn()) return new NextResponse("Not found", { status: 404 });

  let body: { email?: unknown; website?: unknown } = {};
  try {
    const text = await request.text();
    if (text.length > 2000) return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
    body = JSON.parse(text) as typeof body;
  } catch {
    return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
  }

  if (typeof body.website === "string" && body.website.trim() !== "") return NextResponse.json({ ok: true });

  const key = signupKey(request.headers);
  if (await tooManySignups(key)) return NextResponse.json({ error: "Too many tries. Please try again in an hour." }, { status: 429 });
  await recordSignupAttempt(key);

  const email = normalizeEmail(body.email);
  if (!email) return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });

  try {
    if ((await storeSignup(email)) === "new") {
      try {
        await notifyOwner(email);
      } catch (e) {
        console.error("launch signup: the notification email failed", e instanceof Error ? e.message : e);
      }
    }
  } catch (e) {
    console.error("launch signup: could not store the address", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
