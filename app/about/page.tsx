import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const TITLE = "About Biddr";
const DESCRIPTION =
  "Honest auctions for repaired, restored and special cars in Europe. Every car has a past. Ours are just honest about it.";
const HERO_ALT =
  "The repaired black Audi A3 Sportback in a workshop, with the crumpled door it replaced leaning against the wall";
const FOUNDER_ALT = "Taivo Jagomann leaning on the repaired black Audi A3 in a workshop, holding a coffee";

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  openGraph: {
    type: "website",
    title: TITLE,
    description: DESCRIPTION,
    url: "/about",
    images: [{ url: "/images/about/hero-workshop.jpg", width: 1920, height: 823, alt: HERO_ALT }],
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESCRIPTION,
    images: ["/images/about/hero-workshop.jpg"],
  },
};

const eyebrow = "text-xs font-bold uppercase tracking-[0.16em] text-signal";

const MYTHS = [
  {
    myth: "A crashed car is a ruined car.",
    answer:
      "A properly repaired car can be just as good to drive as before the accident. What matters is who repaired it, how, and whether you can see the proof. Biddr listings are built to show exactly that.",
  },
  {
    myth: "Sellers always hide something.",
    answer:
      "On Biddr, sellers describe flaws and repairs, questions and answers are public and a person checks each listing before it goes live.",
  },
  {
    myth: "Auctions are for dealers and insiders.",
    answer:
      "Biddr is built for private buyers. Clear fees shown before you bid, no last-second sniping, and every bidder sees the same car.",
  },
  {
    myth: "Only crashed cars here, then?",
    answer:
      "Repaired cars are our speciality, not our limit. Restored classics, rare specs, youngtimers and tasteful builds are all welcome, if they're a little bit special.",
  },
];

const CHECKS = [
  {
    label: "From the seller",
    text: "The description, known flaws and the repair story. The seller is responsible for it being accurate.",
  },
  {
    label: "Evidence",
    text: "Photos, documents and receipts the seller uploads, so you can see for yourself.",
  },
  {
    label: "Checked by Biddr",
    text: "A person reviews every listing before it goes live, and we check that the car, its registration document and the seller match.",
  },
  {
    label: "Independent reports",
    text: "Where the seller adds them: an inspection by an authorised dealer and a carVertical history report.",
  },
];

export default function AboutPage() {
  return (
    <main>
      {/* 1. Hero */}
      <section aria-labelledby="about-heading" className="container py-12 sm:py-16 lg:py-20">
        <div className="grid gap-8 lg:grid-cols-2 lg:items-end lg:gap-16">
          <div>
            <p className={eyebrow}>About Biddr</p>
            <h1
              id="about-heading"
              className="mt-4 font-wide text-4xl font-extrabold leading-[1.05] tracking-tight sm:text-5xl lg:text-6xl"
            >
              Every car has a past.
              <br />
              <span className="text-signal">Ours are just honest about it.</span>
            </h1>
          </div>
          <div>
            <p className="text-lg leading-relaxed text-mute">
              Biddr is a European auction house for cars with character: crash-repaired, restored, rare or just a bit
              different. We put the whole story on the table, so you can bid with your eyes open.
            </p>
            <div className="mt-6 flex flex-col gap-3 sm:flex-row">
              <Link href="/" className={cn(buttonVariants({ size: "lg" }))}>
                See live auctions
              </Link>
              <Link href="/sell" className={cn(buttonVariants({ variant: "outline", size: "lg" }))}>
                Sell your car
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Wide image */}
      <section className="container">
        <div className="relative aspect-[16/10] w-full overflow-hidden rounded-xl bg-panel sm:aspect-[21/9]">
          <Image
            src="/images/about/hero-workshop.jpg"
            alt={HERO_ALT}
            fill
            priority
            sizes="(min-width: 1280px) 1200px, 100vw"
            className="object-cover object-center"
          />
        </div>
      </section>

      {/* 3. Myths vs facts */}
      <section aria-labelledby="myths-heading" className="container py-12 sm:py-16 lg:py-20">
        <p className={eyebrow}>What people think vs. how it really is</p>
        <h2 id="myths-heading" className="mt-3 font-wide text-3xl font-extrabold tracking-tight md:text-4xl">
          Let&apos;s clear a few things up
        </h2>
        <dl className="mt-8 border-t border-line">
          {MYTHS.map((row) => (
            <div
              key={row.myth}
              className="grid gap-3 border-b border-line py-6 md:grid-cols-2 md:gap-12 md:py-8"
            >
              <dt className="font-wide text-2xl font-extrabold leading-tight tracking-tight text-mute md:text-3xl">
                <span className="sr-only">Myth: </span>
                <span className="line-through decoration-signal decoration-[4px]">{row.myth}</span>
              </dt>
              <dd className="leading-relaxed md:pt-1 md:text-lg">
                <span className="sr-only">Fact: </span>
                {row.answer}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      {/* 3b. What we check, and what we don't */}
      <section aria-labelledby="checks-heading" className="container pb-12 sm:pb-16 lg:pb-20">
        <p className={eyebrow}>What we check, and what we don&apos;t</p>
        <h2 id="checks-heading" className="mt-3 font-wide text-3xl font-extrabold tracking-tight md:text-4xl">
          Honest about cars. Honest about our limits.
        </h2>
        <p className="mt-4 max-w-2xl text-lg leading-relaxed text-mute">
          A listing is made of different kinds of information. We think you should know which is which.
        </p>
        <dl className="mt-8 border-t border-line">
          {CHECKS.map((row) => (
            <div key={row.label} className="grid gap-2 border-b border-line py-6 md:grid-cols-2 md:gap-12 md:py-8">
              <dt className="font-wide text-xl font-extrabold leading-tight tracking-tight md:text-2xl">{row.label}</dt>
              <dd className="leading-relaxed md:text-lg">{row.text}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-8 max-w-3xl font-bold leading-relaxed md:text-lg">
          What we can&apos;t do: inspect every car in person or know everything about its past. So ask the seller, read the
          reports, and if you&apos;re unsure, arrange your own inspection before you bid.
        </p>
      </section>

      {/* 4. Founder story */}
      <section aria-labelledby="founder-heading" className="container pb-12 sm:pb-16 lg:pb-20">
        <div className="grid gap-8 rounded-xl border border-line bg-panel p-5 sm:p-8 md:grid-cols-2 md:items-center md:gap-12 lg:p-12">
          <div className="relative aspect-square w-full overflow-hidden rounded-lg md:order-2">
            <Image
              src="/images/about/founder.jpg"
              alt={FOUNDER_ALT}
              fill
              sizes="(min-width: 768px) 480px, 100vw"
              className="object-cover"
            />
          </div>
          <div className="md:order-1">
            <p className={eyebrow}>Why Biddr exists</p>
            <h2
              id="founder-heading"
              className="mt-3 font-wide text-3xl font-extrabold leading-tight tracking-tight md:text-4xl"
            >
              I crashed my wife&apos;s car. So I sold mine to fix it.
            </h2>
            <div className="mt-5 space-y-4 leading-relaxed">
              <p>
                Not my finest moment. The car was hers, the mistake was mine, and the only way to make it right was to
                fix it myself. So my own car went up for sale, and every euro went into parts.
              </p>
              <p>
                Somewhere between the first bolt and the last, it clicked: a car is basically Lego. If the frame is
                straight, everything else can be unbolted, replaced and made right again.
              </p>
              <p>
                When it was back on the road, one question stuck with me. If I ever sold it, who would believe me? There
                was nowhere to show the work, the before and the after. So I built that place.
              </p>
            </div>
            <p className="mt-6 font-wide text-2xl font-extrabold leading-tight tracking-tight text-signal md:text-3xl">
              The repair is the story, not the secret.
            </p>
            <p className="mt-5">
              <span className="font-bold">Taivo Jagomann</span>
              <span className="text-mute"> · Founder (and still married)</span>
            </p>
          </div>
        </div>
      </section>

      {/* 5. Buyers and sellers */}
      <section aria-label="Buying and selling on Biddr" className="container pb-16 sm:pb-20 lg:pb-24">
        <div className="grid gap-6 md:grid-cols-2">
          <div className="flex flex-col rounded-xl border border-line bg-panel p-5 sm:p-8">
            <h2 className="font-wide text-2xl font-extrabold tracking-tight md:text-3xl">If you&apos;re buying</h2>
            <ul className="mt-4 list-disc space-y-2 pl-5 marker:text-signal">
              <li>See the flaws, repairs and history before you bid</li>
              <li>Ask the seller anything, in public</li>
              <li>Watch the price form in real time</li>
            </ul>
            <div className="mt-auto pt-6">
              <Link href="/" className={cn(buttonVariants({ size: "lg" }), "w-full sm:w-auto")}>
                Find your car
              </Link>
            </div>
          </div>
          <div className="flex flex-col rounded-xl border border-line bg-panel p-5 sm:p-8">
            <h2 className="font-wide text-2xl font-extrabold tracking-tight md:text-3xl">If you&apos;re selling</h2>
            <ul className="mt-4 list-disc space-y-2 pl-5 marker:text-signal">
              <li>Reach enthusiasts across Europe, not just your town</li>
              <li>Bidders with a card hold, so bids are serious</li>
              <li>Free to list. Done in 7 days.</li>
            </ul>
            <div className="mt-auto pt-6">
              <Link href="/sell" className={cn(buttonVariants({ variant: "outline", size: "lg" }), "w-full sm:w-auto")}>
                List your car
              </Link>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
