import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { buttonVariants } from "@/components/ui/button";
import { prelaunchOn } from "@/lib/prelaunch";

const HEADLINE = "Not Every Great Car Has a Perfect Past.";
const INTRO =
  "Discover a new kind of car auction. Biddr brings rebuilt, restored and distinctive vehicles to buyers across Europe.";

export const metadata: Metadata = {
  title: { absolute: "Biddr: Coming soon" },
  description: INTRO,
  robots: { index: false, follow: false },
};
export const dynamic = "force-dynamic";

/**
 * What visitors without the preview cookie see at "/" while PRELAUNCH_MODE is on (the middleware rewrites "/" here;
 * DECISIONS.md point 34). The logo comes from the pre-launch shell in the layout. No legal links (DECISIONS.md point 38).
 */
export default function ComingSoonPage() {
  if (!prelaunchOn()) redirect("/");
  return (
    <main className="container flex max-w-3xl flex-col justify-center py-16 sm:py-24">
      <h1 className="font-wide text-4xl font-extrabold leading-tight tracking-tight [overflow-wrap:anywhere] sm:text-6xl">
        {HEADLINE}
      </h1>
      <p className="mt-6 max-w-xl text-lg text-mute">{INTRO}</p>
      <p className="mt-4 text-lg font-semibold text-signal">Coming soon.</p>
      <p className="mt-8">
        <a href="mailto:hello@biddr.org" className={buttonVariants({ variant: "outline" })}>
          hello@biddr.org
        </a>
      </p>
    </main>
  );
}
