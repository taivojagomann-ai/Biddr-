import type { Metadata } from "next";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { formatEur } from "@/lib/format";
import { buyersPremium, PREMIUM_MAX, PREMIUM_MIN, PREMIUM_RATE } from "@/lib/pricing";
import { SITE_INTRO } from "@/lib/site";

export const metadata: Metadata = {
  title: "How it works",
  description: "How bidding, the refundable card hold, the buyer's premium, reserves and selling work on Biddr.",
};

const EXAMPLE_BID = 40_000;

const SECTIONS = [
  ["bidding", "How bidding works"],
  ["card-hold", "The refundable card hold"],
  ["buyers-premium", "The buyer's premium"],
  ["reserve", "Reserve or no reserve"],
  ["after-the-auction", "Reserve not met: a sale after the auction"],
  ["extensions", "Late bids add 2 minutes"],
  ["badges", "Dealer inspected and Accident repaired"],
  ["history-report", "Vehicle history reports"],
  ["after-you-win", "After you win"],
  ["selling", "How selling works"],
] as const;

function H2({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <h2 id={id} className="scroll-mt-20 font-wide text-xl font-bold sm:text-2xl">
      {children}
    </h2>
  );
}

export default function HowItWorksPage() {
  const premium = buyersPremium(EXAMPLE_BID);
  const pct = `${Math.round(PREMIUM_RATE * 100)}%`;

  return (
    <main className="container max-w-3xl py-10 sm:py-14">
      <h1 className="font-wide text-3xl font-extrabold tracking-tight md:text-4xl">How it works</h1>
      <p className="mt-3 text-mute">
        {SITE_INTRO} Biddr runs online auctions of up to 7 days. Here is what happens when you bid, and when you sell.
      </p>

      <nav aria-labelledby="toc-heading" className="mt-8 rounded-lg border border-line bg-panel p-4">
        <h2 id="toc-heading" className="text-sm font-semibold">
          On this page
        </h2>
        <ul className="mt-2 grid gap-x-6 sm:grid-cols-2">
          {SECTIONS.map(([id, label]) => (
            <li key={id}>
              <a href={`#${id}`} className="inline-flex min-h-11 items-center text-sm underline underline-offset-4 hover:text-signal sm:min-h-9">
                {label}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <div className="mt-10 space-y-12 leading-relaxed [&_p]:mt-3 [&_p]:text-mute [&_strong]:text-chalk">
        <section aria-labelledby="bidding">
          <H2 id="bidding">How bidding works</H2>
          <ol className="mt-4 list-decimal space-y-2 pl-5 text-mute marker:text-chalk">
            <li>
              <strong>Sign in.</strong> One account lets you bid, ask sellers questions and list a car.
            </li>
            <li>
              <strong>Confirm your card.</strong> Before your first bid on a car we place a refundable
              hold on it for the buyer&apos;s premium on your bid (see below).
            </li>
            <li>
              <strong>Bid at least the minimum.</strong> The first bid must be at least the starting bid. After that, each
              bid must beat the current bid by the increment shown, usually {formatEur(250)}.
            </li>
            <li>
              <strong>Watch the page.</strong> Bids, the clock and the high bidder update live. If someone outbids you, the
              auction page tells you.
            </li>
          </ol>
          <p>
            Bids are binding: if you have the highest bid when the clock runs out and the reserve is met, you buy the car.
            You can&apos;t bid on your own car, and you can&apos;t outbid yourself.
          </p>
        </section>

        <section aria-labelledby="card-hold">
          <H2 id="card-hold">The refundable card hold</H2>
          <p>
            Before you bid on a car, we ask your bank to hold the <strong>buyer&apos;s premium on your bid</strong> on your
            card, plus a small buffer of 20% (never more than {formatEur(PREMIUM_MAX)}). If you bid higher, we increase the hold, and your bank may briefly
            show both the old and the new hold. It is not a charge: the money stays in your account, but your bank
            reserves it. This keeps bidding serious.
          </p>
          <p>
            If you don&apos;t win, the hold is released when the auction ends. If you win, it pays the buyer&apos;s premium
            straight after the auction ends. Card holds expire after about 7 days, so we renew yours if the auction is still
            running. If we can&apos;t renew it, your bids stay, but you can&apos;t bid again on that car until you add a card.
          </p>
        </section>

        <section aria-labelledby="buyers-premium">
          <H2 id="buyers-premium">The buyer&apos;s premium</H2>
          <p>
            The winner pays the winning bid to the seller, plus a <strong>{pct} buyer&apos;s premium</strong> to Biddr. The
            premium is at least <strong>{formatEur(PREMIUM_MIN)}</strong> and at most{" "}
            <strong>{formatEur(PREMIUM_MAX)}</strong>. Every bid box shows the total before you bid.
          </p>
          <div className="mt-4 rounded-lg border border-line bg-panel p-4">
            <h3 className="text-sm font-semibold">Example</h3>
            <dl className="mt-2 grid gap-1.5 text-sm">
              <div className="flex justify-between gap-4">
                <dt className="text-mute">Winning bid</dt>
                <dd className="tabular">{formatEur(EXAMPLE_BID)}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-mute">
                  Buyer&apos;s premium ({pct} of {formatEur(EXAMPLE_BID)})
                </dt>
                <dd className="tabular">{formatEur(premium)}</dd>
              </div>
              <div className="flex justify-between gap-4 border-t border-line pt-1.5 font-bold">
                <dt>You pay in total</dt>
                <dd className="tabular">{formatEur(EXAMPLE_BID + premium)}</dd>
              </div>
            </dl>
          </div>
          <p>
            On a {formatEur(5_000)} car, {pct} would be {formatEur(250)}, so the minimum of {formatEur(PREMIUM_MIN)} applies.
            Above {formatEur(PREMIUM_MAX / PREMIUM_RATE)}, the premium stays at {formatEur(PREMIUM_MAX)}.
          </p>
        </section>

        <section aria-labelledby="reserve">
          <H2 id="reserve">Reserve or no reserve</H2>
          <p>
            A <strong>reserve</strong> is the lowest price the seller will accept. Bidders never see the amount. The auction
            shows <strong>Reserve</strong> until bidding reaches it, then <strong>Reserve met</strong>. If bidding ends below
            the reserve, the car doesn&apos;t sell at the auction and every hold is released, but the seller can still agree a
            sale after it (see below).
          </p>
          <p>
            A car marked <strong>No reserve</strong> sells to the highest bidder, whatever the price.
          </p>
        </section>

        <section aria-labelledby="after-the-auction">
          <H2 id="after-the-auction">Reserve not met: a sale after the auction</H2>
          <p>
            When an auction ends with at least one bid but below the reserve, the seller has <strong>7 days</strong> from the
            end of the auction to agree a sale through Biddr with the <strong>top 3 bidders</strong> (each bidder counted once,
            at their own highest bid).
          </p>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-mute">
            <li>
              The seller deals with <strong>one bidder at a time</strong>, starting with the highest. Both can make offers; the
              other side can accept, decline or send a counter-offer.
            </li>
            <li>
              An offer must be at least that bidder&apos;s own highest bid, in whole euros. It stays open for{" "}
              <strong>48 hours</strong> or until the 7 days end. Only one offer is open at a time, and at most 6 offers are
              made with each bidder.
            </li>
            <li>
              The seller moves on to the next bidder only when the current one declines or lets an offer expire. A bidder
              whose turn has passed doesn&apos;t get it back, and later bidders don&apos;t get extra time.
            </li>
            <li>
              <strong>Accepting is binding</strong> for both sides, like winning an auction. The buyer pays the{" "}
              {pct} buyer&apos;s premium on the agreed price (at least {formatEur(PREMIUM_MIN)}, at most {formatEur(PREMIUM_MAX)},
              VAT included), charged to the card used for bidding. Without a saved card, the buyer adds one and pays within 48
              hours, or the sale lapses.
            </li>
            <li>
              During these 7 days, selling or buying this car outside Biddr between the seller and a bidder in turn isn&apos;t
              allowed.
            </li>
          </ul>
          <p>
            Everyone else sees <strong>Reserve not met</strong>, and <strong>Sold after the auction</strong> if a sale is
            agreed.
          </p>
        </section>

        <section aria-labelledby="extensions">
          <H2 id="extensions">Late bids add 2 minutes</H2>
          <p>
            If a bid arrives in the <strong>last 2 minutes</strong>, the end time moves <strong>2 minutes later</strong>. This
            can happen again and again. It means nobody wins by bidding in the final second: everyone always gets a fair
            chance to reply, just like in a room auction.
          </p>
        </section>

        <section aria-labelledby="badges">
          <H2 id="badges">Dealer inspected and Accident repaired</H2>
          <dl className="mt-4 space-y-4">
            <div>
              <dt className="font-semibold">Dealer inspected</dt>
              <dd className="mt-1 text-mute">
                An authorised dealer of the car&apos;s brand inspected it before the auction. The seller arranged the inspection
                and sent us the report. We checked that it comes from an official dealer, matches the car&apos;s VIN and
                mileage, and is no older than 90 days. You can read the highlights on the auction page, and download the
                report when the seller has agreed to share it. If the seller is a dealer and inspected the car themselves,
                the auction page says so. Inspections are optional, so cars without this badge haven&apos;t been inspected by
                a dealer; the specifications say &quot;Not inspected&quot;.
              </dd>
            </div>
            <div>
              <dt className="font-semibold">Accident repaired</dt>
              <dd className="mt-1 text-mute">
                The car had accident damage and has been repaired. The seller describes what was damaged and how it was
                fixed. Biddr doesn&apos;t check the repair itself. If the car was also dealer inspected, it carries the Dealer
                inspected badge and you can read the findings before you bid. If not, the auction page says so clearly: ask
                the seller for repair documents and photos.
              </dd>
            </div>
          </dl>
        </section>

        <section aria-labelledby="history-report">
          <H2 id="history-report">Vehicle history reports</H2>
          <p>
            Sellers can add their own <strong>carVertical</strong> vehicle history report. Our team checks that it matches
            the car: the VIN, mileage records that are no higher than the listing and consistent, and damage records that
            match the seller&apos;s description. Cars with an accepted report carry the <strong>History report</strong>{" "}
            badge and a short summary written by us. You can open the full report only when the seller has agreed to share
            it.
          </p>
          <p>
            Reports are optional. When a car has none, the auction page says so and links to carVertical with the car&apos;s
            VIN already filled in, so you can check its history yourself. For older cars, history databases often have little data,
            so restoration records and photos matter more.
          </p>
        </section>

        <section aria-labelledby="after-you-win">
          <H2 id="after-you-win">After you win</H2>
          <p>
            When the clock runs out with your bid on top and the reserve met, the auction shows <strong>Sold</strong>. Biddr
            then charges the buyer&apos;s premium: it is taken from your card hold, and if the hold can&apos;t be used (for
            example an older, smaller hold or one that expired), the rest or the whole amount is charged to the same card. If your bank asks you to confirm the payment, you have 72 hours to do it on{" "}
            <strong>My purchases</strong>.
          </p>
          <p>
            Once the premium is paid, you and the seller see each other&apos;s name, phone and email. You pay for the car
            directly to the seller and arrange the handover with them.
          </p>
          <p>If the reserve isn&apos;t met, the car doesn&apos;t sell and your hold is released.</p>
        </section>

        <section aria-labelledby="selling">
          <H2 id="selling">How selling works</H2>
          <ol className="mt-4 list-decimal space-y-2 pl-5 text-mute marker:text-chalk">
            <li>
              <strong>Submit your car.</strong> Add the details, its history, photos and your starting price. It takes one
              form, and your answers are saved as you go.
            </li>
            <li>
              <strong>Dealer inspection, if you have one.</strong> If an authorised dealer of your car&apos;s brand, in any
              EU country, has done a pre-sale inspection, upload the report. Reports from independent garages aren&apos;t
              accepted. Inspected cars get the Dealer inspected badge and give buyers more confidence. Accident-repaired
              cars are welcome either way.
            </li>
            <li>
              <strong>Verify your car.</strong> Verify your identity with Stripe (once, for all your listings), add the
              registration certificate and take two photos at the car with a code we give you: the VIN plate and the
              dashboard. Then submit them, and Biddr checks them automatically.
            </li>
            <li>
              <strong>We review the listing</strong> (and check the dealer&apos;s report, if there is one). Once it&apos;s
              approved, we agree the auction dates with you.
            </li>
            <li>
              <strong>Your auction runs</strong> for up to 7 days. If you set a reserve, the car only sells if bidding reaches
              it.
            </li>
          </ol>
          <p id="verified-seller" className="mt-4 scroll-mt-20">
            <strong>Verified seller</strong> on a seller&apos;s card means they verified their identity with an ID document
            and a selfie through Stripe. Every car on Biddr is also checked before it goes live: the seller photographs the VIN
            plate and the odometer with a one-time code, and the VIN, the mileage and the registered owner are compared with
            the listing.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Button asChild>
              <Link href="/sell">Sell your car</Link>
            </Button>
            <Button asChild variant="outline">
              <Link href="/">See live auctions</Link>
            </Button>
          </div>
        </section>
      </div>
    </main>
  );
}
