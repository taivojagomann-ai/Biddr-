"use client";
import type { ContactLink } from "./contact-seller";
import Link from "next/link";
import { Gavel, TimerReset } from "lucide-react";
import { EndRing } from "./end-ring";
import { useEndView } from "@/hooks/use-end-view";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Countdown } from "./countdown";
import { InfoTip } from "@/components/info-tip";
import { CARD_HOLD_HELP, HELP } from "@/lib/help";
import { ReserveBadge } from "./badges";
import { PriceLocked } from "./price-locked";
import { resultLabel, soldPrice } from "@/lib/price-visibility";
import { WatchButton, WatchCount } from "./watch-button";
import { formatEur } from "@/lib/format";
import { buyersPremium, minNextBid, QUICK_INCREMENTS } from "@/lib/pricing";
import { PREVIEW_TEXT } from "@/lib/listing-preview";
import { cn } from "@/lib/utils";
import type { Auction } from "@/lib/types";

export interface BidUiState {
  auction: Auction;
  amount: number;
  setAmount: (n: number) => void;
  onPlaceBid: () => void;
  isLeading: boolean;
  wasOutbid: boolean;
  justExtended: boolean;
  flash: boolean;
  initialNow: number;
  userId: string | null;
  watching: boolean;
  /** Seller's preview of an unpublished listing: nothing can be done yet. */
  preview?: boolean;
  /** "Contact seller" on phones, next to the bid button (null when not offered). */
  contact?: ContactLink | null;
}

/** "See similar cars": the live cars of the same make and model (the search offers past results when there are none). */
export function similarCarsHref(a: Pick<Auction, "make" | "model">): string {
  return `/?${new URLSearchParams({ q: `${a.make} ${a.model}`.trim() })}`;
}

export function BidBox({ auction, amount, setAmount, onPlaceBid, isLeading, wasOutbid, justExtended, flash, initialNow, userId, watching, preview = false }: BidUiState) {
  // Demo listings look live but never take bids (place_bid refuses them too).
  const view = useEndView(auction, userId, initialNow, preview);
  // Past the end time the page treats the auction as over, even before the server has settled it (DECISIONS.md point 45).
  const live = auction.status === "live" && !auction.is_demo && !preview && view.kind !== "closed";
  const paused = live && Boolean(auction.paused_at);
  const minNext = minNextBid(auction);
  const tooLow = amount < minNext;

  return (
    <section id="bid" aria-labelledby="bid-heading" data-end-view={view.kind} className="scroll-mt-24 rounded-xl border border-line bg-panel">
      <h2 id="bid-heading" className="sr-only">Bidding</h2>
      {preview ? null : (
        <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-2">
          <WatchCount auctionId={auction.id} initialCount={auction.watch_count} className="text-xs" />
          <WatchButton
            auctionId={auction.id}
            userId={userId}
            initialWatching={watching}
            initialCount={auction.watch_count}
            className="ml-auto"
          />
        </div>
      )}

      {view.kind !== "running" ? (
        <div className="flex flex-col items-center gap-1 border-b border-line px-4 py-5">
          {view.kind === "ring" ? <p aria-hidden="true" className="text-xs text-mute">Ends in</p> : null}
          <EndRing view={view} size="lg" />
        </div>
      ) : null}

      <div className="grid grid-cols-2 border-b border-line">
        <div className={cn("p-4", flash && "animate-bid-flash")}>
          {auction.price_hidden ? (
            // Signed out, closed auction: the result, never the amount (DECISIONS.md point 9).
            <>
              <p className="text-xs text-mute">{resultLabel(auction.status, auction.bid_count, auction.sold_via, auction.result_voided_at)}</p>
              <PriceLocked blurClassName="text-2xl font-black" />
            </>
          ) : (
            <>
              <p className="text-xs text-mute">
                {auction.status === "sold"
                  ? auction.sold_via === "post_auction"
                    ? "Sold after the auction for"
                    : view.kind === "won"
                      ? "Winning bid"
                      : "Sold for"
                  : auction.current_bid
                    ? "Current bid"
                    : "Starting bid"}
              </p>
              <p className="font-wide text-2xl font-black tabular">
                {formatEur((auction.status === "sold" ? soldPrice(auction) : auction.current_bid) ?? auction.starting_bid)}
              </p>
            </>
          )}
          <p className="text-xs text-mute">{auction.bid_count} {auction.bid_count === 1 ? "bid" : "bids"}</p>
        </div>
        <div className="border-l border-line p-4">
          {view.kind === "running" ? (
            <>
              <p className="flex items-center gap-1 text-xs text-mute">
                {auction.status === "upcoming" ? "Opens" : paused ? "Clock" : "Time left"}
                {auction.status === "live" || auction.status === "upcoming" ? <InfoTip topic={HELP.extension} /> : null}
              </p>
              {paused ? (
                <p className="font-wide text-2xl font-black">Paused</p>
              ) : (
                <Countdown endsAt={auction.ends_at} startsAt={auction.starts_at} status={auction.status}
                  voided={auction.result_voided_at} panel
                  initialNow={initialNow} className="font-wide text-2xl font-black" />
              )}
            </>
          ) : (
            <p className="text-xs text-mute">Reserve</p>
          )}
          <span className="mt-1 flex items-center gap-1">
            <ReserveBadge hasReserve={auction.has_reserve} reserveMet={auction.reserve_met} className="inline-block" />
            <InfoTip topic={auction.has_reserve ? HELP.reserve : HELP.noReserve} />
          </span>
        </div>
      </div>

      {/* Changes here are announced once, by the live region in AuctionLive. */}
      <div className="flex flex-col gap-3 p-4 empty:hidden">
        {justExtended && (
          <p className="flex items-center gap-2 rounded-md bg-signal/10 px-3 py-2 text-sm text-signal">
            <TimerReset className="size-4" aria-hidden /> A late bid added 2 minutes to the clock.
          </p>
        )}
        {isLeading && live && (
          <p className="rounded-md bg-verified/10 px-3 py-2 text-sm font-semibold text-verified">You have the high bid.</p>
        )}
        {wasOutbid && !isLeading && live && (
          <p className="rounded-md bg-signal/10 px-3 py-2 text-sm font-semibold text-signal">You&apos;ve been outbid.</p>
        )}
      </div>

      {view.kind === "won" ? (
        <div className="flex flex-col gap-3 px-4 pb-4">
          <dl className="flex flex-col gap-1 text-sm">
            <div className="flex justify-between gap-3"><dt className="text-mute">Winning bid</dt><dd className="font-bold tabular">{formatEur(soldPrice(auction) ?? 0)}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-mute">Buyer fee</dt><dd className="font-bold tabular">{formatEur(buyersPremium(soldPrice(auction) ?? 0))}</dd></div>
          </dl>
          <Button asChild size="lg" className="h-12">
            <Link href="/account/purchases">Pay buyer fee to see seller</Link>
          </Button>
        </div>
      ) : view.kind === "result" ? (
        <div className="px-4 pb-4">
          <Button asChild size="lg" variant="outline" className="h-12 w-full">
            <Link href={similarCarsHref(auction)}>See similar cars</Link>
          </Button>
        </div>
      ) : view.kind === "closed" ? (
        <p className="px-4 pb-4 text-sm text-mute">Bidding closed. The result appears here as soon as it is confirmed.</p>
      ) : preview ? (
        <div className="flex flex-col gap-3 px-4 pb-4">
          <p id="bid-preview-note" className="text-sm font-semibold">{PREVIEW_TEXT.bidding}.</p>
          <Button size="lg" disabled aria-describedby="bid-preview-note">
            <Gavel aria-hidden />
            Place bid
          </Button>
        </div>
      ) : paused ? (
        <div className="flex flex-col gap-3 px-4 pb-4">
          <p id="bid-paused-note" className="rounded-md bg-signal/10 px-3 py-2 text-sm font-semibold text-signal">
            Auction paused
            <span className="block text-xs font-normal text-mute">No bids are accepted right now. The end time moves forward by the length of the pause.</span>
          </p>
          <Button size="lg" disabled aria-describedby="bid-paused-note">
            <Gavel aria-hidden />
            Bidding paused
          </Button>
        </div>
      ) : live ? (
        <div className="flex flex-col gap-3 px-4 pb-4">
          <div className="grid grid-cols-3 gap-2">
            {QUICK_INCREMENTS.map((inc) => {
              const target = Math.max(minNext, (auction.current_bid ?? auction.starting_bid) + inc);
              return (
                <Button key={inc} type="button" variant="outline" size="sm" onClick={() => setAmount(target)}>
                  +{formatEur(inc)}
                  <span className="sr-only">, sets your bid to {formatEur(target)}</span>
                </Button>
              );
            })}
          </div>

          <label htmlFor="bid-amount" className="text-sm text-mute">Your bid (minimum {formatEur(minNext)})</label>
          <div className="relative">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-mute">€</span>
            <Input id="bid-amount" inputMode="numeric" pattern="[0-9]*" className="h-12 pl-7 font-wide text-lg font-bold tabular"
              value={amount ? String(amount) : ""}
              onChange={(e) => setAmount(Number(e.target.value.replace(/\D/g, "")) || 0)}
              aria-invalid={tooLow} aria-describedby="bid-premium" />
          </div>

          <div className="flex items-start justify-between gap-1">
            <p id="bid-premium" className="min-w-0 text-xs text-mute">
              {tooLow
                ? `Enter at least ${formatEur(minNext)}.`
                : `If you win, you pay ${formatEur(amount + buyersPremium(amount))}, including the ${formatEur(buyersPremium(amount))} buyer's premium.`}
            </p>
            <InfoTip topic={HELP.premium} className="-mt-1" />
          </div>

          <Button size="lg" onClick={onPlaceBid} disabled={tooLow || isLeading}>
            <Gavel aria-hidden />
            {isLeading ? "You're leading" : `Bid ${formatEur(amount || minNext)}`}
          </Button>

          <p className="flex gap-2 text-xs text-mute">
            <InfoTip topic={CARD_HOLD_HELP} className="-mt-1" />
            <span>
              Before you bid we place a refundable hold on your card for the buyer&apos;s premium on your bid (plus a small buffer). It is released when the auction ends unless you win.{" "}
              <Link href="/how-it-works#bidding" className="inline-block py-1 text-chalk underline underline-offset-4 hover:text-signal">
                How bidding works
              </Link>
            </span>
          </p>
        </div>
      ) : (
        <p className="px-4 pb-4 text-sm text-mute">
          {auction.is_demo
            ? "This is a demo listing. Bidding is turned off."
            : auction.status === "upcoming"
            ? "Bidding opens when the timer runs out. Ask the seller questions below in the meantime."
            : auction.status === "withdrawn"
              ? auction.result_voided_at
              ? "The result of this auction was declared void. No one won the car."
              : "This auction was withdrawn. No one won the car, and all bids were cancelled."
              : "This auction has closed."}
        </p>
      )}
    </section>
  );
}
