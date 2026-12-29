"use server";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { PREVIEW_COOKIE, PREVIEW_MAX_AGE_SECONDS, prelaunchOn, previewCookieValue } from "@/lib/prelaunch";
import { failedTries, ipKey, MAX_FAILED_TRIES_PER_HOUR, passwordMatches, recordFailure } from "@/lib/prelaunch-server";

export type PreviewState = { error?: string; done?: boolean };

/** /test: the password gets the visitor a 30-day preview cookie. Wrong tries are limited to 10 per visitor per hour. */
export async function enterPreview(_prev: PreviewState, formData: FormData): Promise<PreviewState> {
  if (!prelaunchOn()) redirect("/");
  const password = process.env.PRELAUNCH_PASSWORD;
  if (!password) return { error: "The preview is not set up yet." };

  const key = ipKey(await headers());
  if ((await failedTries(key)) >= MAX_FAILED_TRIES_PER_HOUR) return { error: "Too many tries. Try again in an hour." };

  const input = String(formData.get("password") ?? "").slice(0, 200);
  if (!passwordMatches(input)) {
    await recordFailure(key);
    return { error: "That password is not right." };
  }

  (await cookies()).set(PREVIEW_COOKIE, await previewCookieValue(password), {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: PREVIEW_MAX_AGE_SECONDS,
  });
  // The client then loads "/" afresh (a full page load): the root layout, which differs for visitors with and
  // without access, is not rendered again on a soft navigation.
  return { done: true };
}

/** The footer's "Leave preview": clears the cookie. */
export async function leavePreview(): Promise<void> {
  (await cookies()).set(PREVIEW_COOKIE, "", { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 });
}
