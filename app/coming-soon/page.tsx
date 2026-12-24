import type { Metadata } from "next";
import Image from "next/image";
import { redirect } from "next/navigation";
import { ArrowRight, Bell, Gavel, Globe } from "lucide-react";
import { LaunchSignupForm } from "@/components/prelaunch/launch-signup-form";
import { buttonVariants } from "@/components/ui/button";
import { prelaunchOn } from "@/lib/prelaunch";

const INTRO =
  "Discover a new kind of car auction. Biddr brings rebuilt, restored and distinctive vehicles to buyers across Europe.";

export const metadata: Metadata = {
  title: { absolute: "Biddr: Coming soon" },
  description: INTRO,
  robots: { index: false, follow: false },
};
export const dynamic = "force-dynamic";

const POINTS = [
  { Icon: Gavel, title: "Cars with a story", text: "Repaired, restored, rare" },
  { Icon: Globe, title: "Built for Europe", text: "Buyers and sellers across the EU" },
  { Icon: Bell, title: "Be among the first", text: "Early access when we open" },
];

/**
 * What visitors without the preview cookie see at "/" while PRELAUNCH_MODE is on (the middleware rewrites "/" here;
 * DECISIONS.md point 34). The logo (header) and the cookie settings (footer) come from the pre-launch shell in the layout.
 * No legal links (DECISIONS.md point 38). The launch list form is DECISIONS.md point 44.
 */
export default function ComingSoonPage() {
  if (!prelaunchOn()) redirect("/");
  return (
    <>
      <section className="container grid grid-cols-[minmax(0,1fr)] gap-10 py-12 sm:py-16 lg:grid-cols-[repeat(2,minmax(0,1fr))] lg:items-center lg:gap-14 lg:py-24">
        <div>
          <p className="inline-flex items-center gap-3 text-xs font-bold uppercase tracking-[0.18em] text-signal">
            <span className="relative flex h-2.5 w-2.5" aria-hidden="true">
              <span className="absolute inset-0 rounded-full bg-signal motion-safe:animate-ring-out" />
              <span className="relative h-2.5 w-2.5 rounded-full bg-signal" />
            </span>
            Coming soon
          </p>
          <h1 className="mt-5 font-wide text-4xl font-extrabold leading-[1.05] tracking-tight [overflow-wrap:anywhere] sm:text-5xl lg:text-[64px]">
            Not every great car has a <span className="text-signal">perfect past</span>
          </h1>
          <p className="mt-6 max-w-xl text-lg text-mute">{INTRO}</p>
          <p className="mt-8">
            <a href="#notify" className={buttonVariants({ size: "lg" })}>
              Join the launch list
              <ArrowRight aria-hidden="true" />
            </a>
          </p>
        </div>
        <Image
          src="/coming-soon-car.jpg"
          alt="A dark green classic coupé in a dim workshop with tall windows"
          width={840}
          height={501}
          priority
          sizes="(min-width: 1024px) 50vw, 100vw"
          className="h-auto w-full rounded-[20px]"
        />
      </section>

      <section aria-label="What Biddr is" className="border-y border-line bg-panel">
        <ul className="container grid gap-6 py-8 sm:grid-cols-3">
          {POINTS.map(({ Icon, title, text }) => (
            <li key={title} className="flex items-center gap-4">
              <Icon aria-hidden="true" className="size-8 shrink-0 text-signal" strokeWidth={1.5} />
              <div>
                <p className="font-semibold">{title}</p>
                <p className="text-sm text-mute">{text}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section id="notify" aria-labelledby="notify-heading" className="container scroll-mt-6 py-14 sm:py-20">
        <div className="mx-auto max-w-xl text-center">
          <h2 id="notify-heading" className="font-wide text-3xl font-extrabold tracking-tight sm:text-4xl">
            Be there from the beginning
          </h2>
          <p className="mt-4 text-lg text-mute">Join the list and get one email when Biddr goes live.</p>
          <LaunchSignupForm />
        </div>
      </section>
    </>
  );
}
