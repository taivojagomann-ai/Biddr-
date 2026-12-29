import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { hasPreviewAccess, PREVIEW_COOKIE, prelaunchOn } from "@/lib/prelaunch";
import { PreviewForm } from "./preview-form";

export const metadata: Metadata = { title: "Preview", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function PreviewPage() {
  // Not in pre-launch mode, or already in: nothing to do here.
  if (!prelaunchOn() || (await hasPreviewAccess((await cookies()).get(PREVIEW_COOKIE)?.value))) redirect("/");
  return (
    <main className="container max-w-xl py-12 sm:py-16">
      <h1 className="font-wide text-3xl font-extrabold tracking-tight">Preview</h1>
      <p className="mt-3 text-mute">Biddr is not open yet. Enter the password to look around.</p>
      <PreviewForm />
    </main>
  );
}
