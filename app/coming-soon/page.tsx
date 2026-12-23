import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { buttonVariants } from "@/components/ui/button";
import { prelaunchOn } from "@/lib/prelaunch";

export const metadata: Metadata = { title: { absolute: "Biddr: Coming soon" }, robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/**
 * What visitors without the preview cookie see at "/" while PRELAUNCH_MODE is on (the middleware rewrites "/" here;
 * DECISIONS.md point 34). The logo comes from the pre-launch shell in the layout. No legal links (DECISIONS.md point 38).
 */
export default function ComingSoonPage() {
  if (!prelaunchOn()) redirect("/");
  return (
    <main className="container flex max-w-3xl flex-col justify-center py-16 sm:py-24">
      <h1 className="font-wide text-4xl font-extrabold leading-tight tracking-tight sm:text-6xl">
        Every car has a past. Ours are just honest about it.
      </h1>
      <p className="mt-6 max-w-xl text-lg text-mute">
        Biddr is a European auction house for repaired, restored and special cars. We&apos;re opening soon.
      </p>
      <p className="mt-8">
        <a href="mailto:hello@biddr.org" className={buttonVariants({ variant: "outline" })}>
          hello@biddr.org
        </a>
      </p>
    </main>
  );
}
