"use client";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/info-tip";
import { HELP } from "@/lib/help";
import { Countdown } from "./countdown";
import { formatEur } from "@/lib/format";
import { minNextBid } from "@/lib/pricing";
import { PREVIEW_TEXT } from "@/lib/listing-preview";
import { cn } from "@/lib/utils";
import type { BidUiState } from "./bid-box";
import Link from "next/link";
import { MessageCircle } from "lucide-react";
import { EndRing } from "./end-ring";
import { similarCarsHref } from "./bid-box";
import { useEndView } from "@/hooks/use-end-view";
import { buyersPremium } from "@/lib/pricing";
import { contactLabel } from "./contact-seller";
import { PriceLocked } from "./price-locked";
import { isClosedStatus, resultLabel, soldPrice } from "@/lib/price-visibility";

/** Below the lg breakpoint (no sidebar), this bar pinned to the bottom of the viewport on the auction page. */
export function StickyBidBar({ auction, onPlaceBid, isLeading, wasOutbid, flash, initialNow, setAmount, userId, justExtended, preview = false, contact = null }: BidUiState) {
  const view = useEndView(auction, userId, initialNow, preview);
  // Past the end time the page treats the auction as over, even before the server has settled it (DECISIONS.md point 45).
  const live = auction.status === "live" && !auction.is_demo && !preview && view.kind !== "closed";
  const paused = live && Boolean(auction.paused_at);
  // Only while the auction is upcoming or live (the status updates live on this page).
  const showContact = Boolean(contact) && (auction.status === "upcoming" || auction.status === "live");
  const price = (auction.status === "sold" ? soldPrice(auction) : auction.current_bid) ?? auction.starting_bid;
  if (view.kind !== "running") {
    // The last minute and the end: a ring with the seconds, the words next to it, the price on the right, the button below.
    const won = view.kind === "won";
    const words =
      view.kind === "ring" ? (
        // The time is in the ring only; here the label and the current bid (no second countdown).
        <>
          <p aria-hidden="true" className="text-xs text-mute">Ends in</p>
          <p className={cn("flex flex-wrap items-baseline gap-x-1.5", flash && "animate-bid-flash")}>
            <span className="text-xs text-mute">{auction.current_bid ? "Current bid" : "Starting bid"}</span>
            <span className="font-wide text-lg font-black leading-tight tabular">{formatEur(price)}</span>
          </p>
        </>
      ) : view.kind === "closed" ? (
        <p className="font-wide text-base font-black leading-tight">Bidding closed</p>
      ) : won ? (
        <p className="font-wide text-base font-black leading-tight text-[#22C55E]">You won!</p>
      ) : (
        <p className="font-wide text-base font-black leading-tight">{view.label}</p>
      );
    return (
      <div data-sticky-bottom="bid" data-end-view={view.kind} className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-panel/95 pb-safe pt-3 backdrop-blur lg:hidden">
        <div className="container flex flex-col gap-3">
          <div className="flex items-center gap-3">
            <EndRing view={view} size="sm" />
            <div className="min-w-0 flex-1">{words}</div>
            {view.kind === "ring" ? null : auction.price_hidden ? (
              <div className="min-w-0 text-right">
                <PriceLocked blurClassName="text-lg font-black leading-tight" />
              </div>
            ) : (
              <div className={cn("min-w-0 text-right", flash && "animate-bid-flash")}>
                <p className="text-xs text-mute">{won ? "Winning bid" : auction.status === "sold" ? "Sold for" : auction.current_bid ? "Current bid" : "Starting bid"}</p>
                <p className="font-wide text-lg font-black leading-tight tabular">{formatEur(price)}</p>
                {won ? <p className="text-xs text-mute">Buyer fee {formatEur(buyersPremium(price))}</p> : null}
              </div>
            )}
          </div>
          {view.kind === "ring" ? (
            <div className="flex items-center gap-3">
              {showContact && contact ? (
                <Button asChild size="icon" variant="outline" className="size-12 shrink-0">
                  <Link href={contact.href} aria-label={contactLabel(contact)}>
                    <MessageCircle aria-hidden className="!size-5" />
                  </Link>
                </Button>
              ) : null}
              <Button size="lg" className="h-12 flex-1" disabled={isLeading || auction.is_demo} onClick={() => { setAmount(minNextBid(auction)); onPlaceBid(); }}>
                {auction.is_demo ? "Demo only" : isLeading ? "Leading" : "Place bid"}
              </Button>
            </div>
          ) : won ? (
            <Button asChild size="lg" className="h-12 w-full">
              <Link href="/account/purchases">Pay buyer fee to see seller</Link>
            </Button>
          ) : view.kind === "result" ? (
            <Button asChild size="lg" variant="outline" className="h-12 w-full">
              <Link href={similarCarsHref(auction)}>See similar cars</Link>
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div data-sticky-bottom="bid" data-end-view={view.kind} className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-panel/95 pb-safe pt-3 backdrop-blur lg:hidden">
      {justExtended ? <p className="container pb-2 text-xs font-semibold text-signal">A late bid added 2 minutes to the clock.</p> : null}
      <div className="container flex items-center gap-3">
        <div className={cn("min-w-0 flex-1 rounded-md", flash && "animate-bid-flash")}>
          {auction.price_hidden ? (
            <>
              <p className="text-xs text-mute">{resultLabel(auction.status, auction.bid_count, auction.sold_via, auction.result_voided_at)}</p>
              <PriceLocked blurClassName="text-lg font-black leading-tight" />
            </>
          ) : (
            <>
              <p className={cn("text-xs", wasOutbid && !isLeading && live ? "font-semibold text-signal" : "text-mute")}>
                {isLeading
                  ? "Your high bid"
                  : wasOutbid && live
                    ? "You've been outbid"
                    : auction.status === "sold"
                      ? auction.sold_via === "post_auction"
                        ? "Sold after the auction for"
                        : "Sold for"
                      : auction.current_bid
                        ? "Current bid"
                        : "Starting bid"}
              </p>
              <p className="font-wide text-lg font-black leading-tight tabular">
                {formatEur((auction.status === "sold" ? soldPrice(auction) : auction.current_bid) ?? auction.starting_bid)}
              </p>
            </>
          )}
        </div>
        {preview ? (
          <p id="sticky-bid-preview-note" className="max-w-[9rem] text-right text-xs font-semibold leading-snug">
            {PREVIEW_TEXT.bidding}.
          </p>
        ) : (
          <div className="min-w-0 max-w-[50%] text-right">
            <p className="flex items-center justify-end gap-1 text-xs text-mute">
              {auction.status === "upcoming" ? "Opens in" : "Ends in"}
              {live || auction.status === "upcoming" ? (
                <InfoTip topic={HELP.extension} className="[@media(pointer:coarse)]:-mx-2.5" />
              ) : null}
            </p>
            {paused ? (
              <p className="font-wide text-lg font-black leading-tight">Paused</p>
            ) : (
              <Countdown endsAt={auction.ends_at} startsAt={auction.starts_at} status={auction.status}
                voided={auction.result_voided_at} panel
                initialNow={initialNow}
                className={cn("font-wide font-black leading-tight", isClosedStatus(auction.status) ? "text-sm" : "text-lg")} />
            )}
          </div>
        )}
        {showContact && contact ? (
          <Button asChild size="icon" variant="outline" className="size-12 shrink-0">
            <Link href={contact.href} aria-label={contactLabel(contact)}>
              <MessageCircle aria-hidden className="!size-5" />
            </Link>
          </Button>
        ) : null}
        <Button size="lg" className="shrink-0" disabled={!live || paused || isLeading}
          aria-describedby={preview ? "sticky-bid-preview-note" : undefined}
          onClick={() => { setAmount(minNextBid(auction)); onPlaceBid(); }}>
          {auction.is_demo ? "Demo only" : paused ? "Paused" : isClosedStatus(auction.status) ? "Closed" : isLeading ? "Leading" : "Place bid"}
        </Button>
      </div>
    </div>
  );
}
