"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Handshake, MessageCircle } from "lucide-react";
import { ConfirmButton } from "@/app/admin/auctions/[id]/confirm-button";
import {
  acceptPostAuctionOffer,
  declinePostAuction,
  makePostAuctionOffer,
  offerToNextPostAuctionBidder,
  type PostAuctionResult,
} from "@/app/post-auction/actions";
import { LocalDateTime } from "@/components/local-date-time";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useMinuteNow } from "@/hooks/use-minute-now";
import { formatEur, formatTimeLeft, formatTimeLeftSpoken } from "@/lib/format";
import {
  OFFER_STATUS_TEXT,
  POST_AUCTION_MAX_OFFERS,
  OFF_PLATFORM_NOTICE,
  POST_AUCTION_RULE,
  TURN_STATUS_TEXT,
  type PostAuctionView,
} from "@/lib/post-auction-shared";
import { buyersPremium } from "@/lib/pricing";
import { cn } from "@/lib/utils";

function useRun() {
  const router = useRouter();
  const [result, setResult] = useState<PostAuctionResult | null>(null);
  const [pending, setPending] = useState(false);
  const run = async (p: () => Promise<PostAuctionResult>) => {
    setPending(true);
    const r = await p();
    setPending(false);
    setResult(r);
    if (r.ok) router.refresh();
    return r.ok;
  };
  return { run, pending, result };
}

/** Price, buyer's premium (VAT included, as for auction wins) and the total. */
function PriceBreakdown({ amount }: { amount: number }) {
  const premium = buyersPremium(amount);
  return (
    <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 rounded-md border border-line p-3 text-sm text-chalk">
      <dt>Price of the car (paid to the seller)</dt>
      <dd className="text-right tabular">{formatEur(amount)}</dd>
      <dt>Buyer&apos;s premium (paid to Biddr, VAT included)</dt>
      <dd className="text-right tabular">{formatEur(premium)}</dd>
      <dt className="font-semibold">Total</dt>
      <dd className="text-right font-semibold tabular">{formatEur(amount + premium)}</dd>
    </dl>
  );
}

function OfferForm({
  view,
  min,
  counter,
  run,
  pending,
}: {
  view: PostAuctionView;
  min: number;
  counter: boolean;
  run: (p: () => Promise<PostAuctionResult>) => Promise<boolean>;
  pending: boolean;
}) {
  const id = useId();
  const [value, setValue] = useState(String(min));
  const amount = Number(value.replace(/\D/g, ""));
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        void run(() => makePostAuctionOffer({ auctionId: view.auctionId, amount }));
      }}
    >
      <label htmlFor={`${id}-amount`} className="block text-sm font-semibold">
        {counter ? "Your counter-offer" : "Your offer"} (whole euros, at least {formatEur(min)})
      </label>
      <div className="flex flex-wrap gap-2">
        <div className="relative w-40">
          <span aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-mute">
            €
          </span>
          <Input
            id={`${id}-amount`}
            inputMode="numeric"
            pattern="[0-9]*"
            className="h-11 pl-7 tabular"
            value={value}
            onChange={(e) => setValue(e.target.value.replace(/\D/g, ""))}
            aria-describedby={`${id}-hint`}
          />
        </div>
        <Button type="submit" className="min-h-11" disabled={pending || !amount}>
          {pending ? "Sending…" : counter ? "Send counter-offer" : "Make offer"}
        </Button>
      </div>
      <p id={`${id}-hint`} className="text-xs text-mute">
        Open for 48 hours, or until the 7 days end. {view.offersLeft} of {POST_AUCTION_MAX_OFFERS} offers left with this bidder.
      </p>
    </form>
  );
}

/**
 * The post-auction sale (DECISIONS.md point 12a) for the seller or the bidder in turn: the
 * deadline and countdown, the rule about dealing outside Biddr, the offers, and Make offer /
 * Accept / Decline / Counter, plus "Offer to the next bidder" for the seller.
 */
export function PostAuctionPanel({
  view,
  initialNow,
  headingLevel = 2,
  anchorId = "after-auction",
  showTitle = false,
}: {
  view: PostAuctionView;
  initialNow: number;
  headingLevel?: 2 | 3;
  /** Unique per page (My listings can show several). */
  anchorId?: string;
  /** Name the car in the heading (on My purchases, away from the auction page). */
  showTitle?: boolean;
}) {
  const now = useMinuteNow(initialNow);
  const { run, pending, result } = useRun();
  const H = headingLevel === 2 ? "h2" : "h3";
  const Sub = headingLevel === 2 ? "h3" : "h4";
  const headingId = useId();
  const seller = view.role === "seller";
  const left = Date.parse(view.until) - now;
  const focus = seller ? view.current : view.myTurn;
  const open = view.open;
  const openToMe = open && open.to_user_id === view.userId;
  const openFromMe = open && open.from_user_id === view.userId;
  const minOffer = focus?.highest_bid ?? 0;

  const heading = view.sold
    ? "Sold after the auction"
    : !view.windowOpen
      ? "The sale after the auction has ended"
      : seller
        ? "Reserve not met: you can still agree a sale"
        : "The seller can agree a sale with you";

  const feedback = result ? (
    result.ok ? (
      <p role="status" className="text-sm">
        {result.message}
      </p>
    ) : (
      <p role="alert" className="text-sm text-status-danger">
        {result.error}
      </p>
    )
  ) : (
    <p role="status" className="sr-only" />
  );

  return (
    <section id={anchorId} aria-labelledby={headingId} data-post-auction={view.role} className="scroll-mt-24 space-y-4 rounded-xl border border-signal/50 bg-panel p-4 sm:p-5">
      <H id={headingId} className="flex items-center gap-2 font-wide text-lg font-bold">
        <Handshake aria-hidden className="size-5 shrink-0 text-signal" />
        {heading}
        {showTitle ? (
          <>
            {": "}
            <Link href={`/auctions/${view.auctionId}`} className="underline underline-offset-4 hover:text-signal">
              {view.title}
            </Link>
          </>
        ) : null}
      </H>

      {view.sold ? (
        <p className="text-sm">
          {view.sold.youBought ? (
            <>
              You bought this car after the auction for <span className="font-semibold tabular">{formatEur(view.sold.price)}</span>. The
              buyer&apos;s premium is charged to your card; see{" "}
              <Link href="/account/purchases" className="font-semibold underline underline-offset-4 hover:text-signal">
                My purchases
              </Link>
              .
            </>
          ) : seller ? (
            <>
              Sold to {view.sold.buyerName} for <span className="font-semibold tabular">{formatEur(view.sold.price)}</span>. Biddr charges
              the buyer&apos;s premium; once it&apos;s paid you both get each other&apos;s contact details on{" "}
              <Link href="/account/listings" className="font-semibold underline underline-offset-4 hover:text-signal">
                My listings
              </Link>
              .
            </>
          ) : (
            "The seller agreed a sale with another bidder."
          )}
        </p>
      ) : !view.windowOpen ? (
        <p className="text-sm text-mute">
          {view.closeReason === "withdrawn"
            ? "The listing was withdrawn."
            : view.closeReason === "relisted"
              ? "The car was listed again."
              : view.closeReason === "admin"
                ? "Biddr closed it."
                : "The 7 days ended without a deal."}
        </p>
      ) : (
        <>
          <p className="text-sm">
            {seller ? "You have until " : "You can agree a sale until "}
            <LocalDateTime iso={view.until} />
            {left > 0 ? (
              <>
                {" "}
                (<span aria-hidden className="tabular">{formatTimeLeft(left)}</span>
                <span className="sr-only">{formatTimeLeftSpoken(left)}</span> left)
              </>
            ) : null}
            . {seller ? "You negotiate with one bidder at a time, highest first." : null}
          </p>
          <p className="rounded-md border border-line bg-asphalt/60 px-3 py-2 text-sm font-semibold">{POST_AUCTION_RULE}</p>
          <p className="text-xs text-mute">{OFF_PLATFORM_NOTICE}</p>
        </>
      )}

      {seller && view.turns.length ? (
        <div>
          <Sub className="text-sm font-semibold">Eligible bidders, in order</Sub>
          <ol className="mt-2 divide-y divide-line rounded-md border border-line text-sm">
            {view.turns.map((t) => (
              <li key={t.bidder_id} className={cn("flex flex-wrap items-center justify-between gap-2 px-3 py-2", t.status === "active" && "bg-signal/5")}>
                <span>
                  <span className="tabular text-mute">{t.position}.</span> <span className="font-semibold">{t.username}</span>, highest bid{" "}
                  <span className="tabular">{formatEur(t.highest_bid)}</span>
                </span>
                <span className={cn("text-xs", t.status === "active" ? "font-semibold text-signal" : "text-mute")}>
                  {t.status === "waiting" && view.windowOpen ? "Still eligible" : TURN_STATUS_TEXT[t.status]}
                </span>
              </li>
            ))}
          </ol>
        </div>
      ) : null}

      {!seller && view.myTurn && view.myTurn.status !== "active" && !view.sold ? (
        <p className="text-sm text-mute">Your turn has ended: {TURN_STATUS_TEXT[view.myTurn.status].toLowerCase()}.</p>
      ) : null}

      {focus && view.offers.length ? (
        <div>
          <Sub className="text-sm font-semibold">{seller ? `Offers with ${focus.username}` : "Offers"}</Sub>
          <ol className="mt-2 space-y-1 text-sm" data-offer-history>
            {view.offers.map((o) => (
              <li key={o.id} className="flex flex-wrap items-baseline justify-between gap-x-3 border-b border-line pb-1">
                <span>
                  {o.fromName} offered <span className="font-semibold tabular">{formatEur(o.amount)}</span>
                </span>
                <span className="text-xs text-mute">
                  {OFFER_STATUS_TEXT[o.status]}
                  {o.status === "open" ? (
                    <>
                      , until <LocalDateTime iso={o.expires_at} />
                    </>
                  ) : null}
                </span>
              </li>
            ))}
          </ol>
        </div>
      ) : null}

      {view.canAct && focus ? (
        <div className="space-y-3">
          {seller ? (
            <p className="text-sm">
              In turn now: <span className="font-semibold">{focus.username}</span>, highest bid{" "}
              <span className="tabular">{formatEur(focus.highest_bid)}</span>.
            </p>
          ) : (
            <p className="text-sm">Your highest bid was {formatEur(focus.highest_bid)}. Offers must be at least that.</p>
          )}

          {openToMe && open ? (
            <div className="space-y-3 rounded-md border border-line p-3">
              <p className="text-sm">
                {seller ? `${focus.username} offers` : "The seller offers"}{" "}
                <span className="font-semibold tabular">{formatEur(open.amount)}</span>. Answer by <LocalDateTime iso={open.expires_at} />.
              </p>
              <div className="flex flex-wrap gap-2">
                <ConfirmButton
                  label="Accept"
                  variant="default"
                  className="min-h-11"
                  disabled={pending}
                  title={`Accept ${formatEur(open.amount)}?`}
                  description={
                    <>
                      {seller ? (
                        <p>The car is sold to {focus.username} for {formatEur(open.amount)}. The buyer pays the buyer&apos;s premium to Biddr and the price to you.</p>
                      ) : (
                        <PriceBreakdown amount={open.amount} />
                      )}
                      <p className="font-semibold text-chalk">Accepting is binding, like winning an auction.</p>
                      {!seller ? <p>The buyer&apos;s premium is charged to the card you used for bidding. If there&apos;s none, you add one on My purchases.</p> : null}
                    </>
                  }
                  confirmLabel="Accept, binding"
                  onConfirm={() => run(() => acceptPostAuctionOffer({ offerId: open.id, auctionId: view.auctionId }))}
                >
                  {result && !result.ok ? (
                    <p role="alert" className="text-sm text-status-danger">
                      {result.error}
                    </p>
                  ) : null}
                </ConfirmButton>
                <ConfirmButton
                  label="Decline"
                  className="min-h-11"
                  disabled={pending}
                  title={seller ? "Decline this offer?" : "Decline the car?"}
                  description={
                    seller ? (
                      <p>{focus.username} can still make another offer, and you can make one too.</p>
                    ) : (
                      <p>Your turn ends and you can&apos;t buy this car after the auction any more. To ask for a different price, send a counter-offer instead.</p>
                    )
                  }
                  confirmLabel="Decline"
                  destructive
                  onConfirm={() => run(() => declinePostAuction({ auctionId: view.auctionId }))}
                />
              </div>
              {view.offersLeft > 0 ? <OfferForm view={view} min={minOffer} counter run={run} pending={pending} /> : null}
            </div>
          ) : openFromMe && open ? (
            <p className="rounded-md border border-line p-3 text-sm">
              Your offer of <span className="font-semibold tabular">{formatEur(open.amount)}</span> is open until{" "}
              <LocalDateTime iso={open.expires_at} />. Waiting for {seller ? focus.username : "the seller"}.
            </p>
          ) : view.offersLeft > 0 ? (
            <OfferForm view={view} min={minOffer} counter={false} run={run} pending={pending} />
          ) : (
            <p className="text-sm text-mute">No offers left with this bidder.</p>
          )}

          {!seller && !openToMe ? (
            <ConfirmButton
              label="I'm not interested"
              size="sm"
              disabled={pending}
              title="Decline the car?"
              description={<p>Your turn ends and you can&apos;t buy this car after the auction any more.</p>}
              confirmLabel="Decline"
              destructive
              onConfirm={() => run(() => declinePostAuction({ auctionId: view.auctionId }))}
            />
          ) : null}
        </div>
      ) : null}

      {seller && view.next ? (
        <ConfirmButton
          label={`Offer to the next bidder (${view.next.username}, highest bid ${formatEur(view.next.highestBid)})`}
          variant="default"
          className="min-h-11 whitespace-normal text-left"
          disabled={pending}
          title={`Offer the car to ${view.next.username}?`}
          description={
            <p>
              It becomes their turn and they&apos;re told. Their highest bid was {formatEur(view.next.highestBid)}; offers must be at least
              that. The earlier bidders&apos; turns don&apos;t come back.
            </p>
          }
          confirmLabel="Offer to the next bidder"
          onConfirm={() => run(() => offerToNextPostAuctionBidder({ auctionId: view.auctionId }))}
        />
      ) : seller && view.windowOpen && !view.current && !view.next ? (
        <p className="text-sm text-mute">There are no more eligible bidders.</p>
      ) : null}

      {view.conversationHref && view.windowOpen ? (
        <Link href={view.conversationHref} className="inline-flex min-h-11 items-center gap-2 text-sm underline underline-offset-4 hover:text-signal">
          <MessageCircle aria-hidden className="size-4" />
          Open your conversation
        </Link>
      ) : null}

      {feedback}
    </section>
  );
}
