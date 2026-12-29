"use client";
import { rpcValue } from "@/lib/supabase/rpc-rows";
import { PRIVATE_BUYER_NOTE } from "@/lib/business";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { stripeAppearance, stripePromise } from "@/lib/stripe-client";
import { Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";
import { CircleCheck, Loader2, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { BiddingTermsForm } from "@/components/bidding-terms-form";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { bidErrorMessage } from "@/lib/errors";
import { acknowledgeWithdrawal } from "@/app/legal/actions";
import { formatEur } from "@/lib/format";
import { buyersPremium, holdCovers, holdForBid, minNextBid, QUICK_INCREMENTS } from "@/lib/pricing";
import type { Auction, BidderStatus, HoldResponse, PlaceBidResult } from "@/lib/types";

const appearance = stripeAppearance;

type Step =
  | { kind: "signin" }
  | { kind: "loading" }
  | { kind: "profile" }
  | { kind: "terms"; version: string }
  | { kind: "hold"; clientSecret: string; amountEur: number }
  | { kind: "confirm"; autoPlace?: boolean }
  | { kind: "success"; result: PlaceBidResult }
  | { kind: "error"; title: string; message: string; final?: boolean };

function isBidderStatus(v: unknown): v is BidderStatus {
  return (
    typeof v === "object" && v !== null &&
    typeof (v as BidderStatus).profile_complete === "boolean" &&
    typeof (v as BidderStatus).terms_accepted === "boolean" &&
    typeof (v as BidderStatus).current_version === "string"
  );
}

interface BidModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  auction: Auction;
  amount: number;
  setAmount: (n: number) => void;
  userId: string | null;
  /** What is held on the member's card for this auction (euros), or null. */
  heldEur: number | null;
  /** The hold changed (a new amount), or is no longer valid (null). */
  onHoldChange: (amountEur: number | null) => void;
  onBidPlaced: (r: PlaceBidResult) => void;
}

export function BidModal(props: BidModalProps) {
  const { open, onOpenChange, auction, userId, heldEur } = props;
  const [step, setStep] = useState<Step>({ kind: "loading" });

  // The dialog is opened from state (bid box or sticky bar), not a DialogTrigger, so Radix
  // doesn't know where to send focus on close. Remember the opener and return focus there.
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (open && document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
      opener.current = document.activeElement;
    }
  }, [open]);

  // Profile, then terms: each step is skipped when already done. The card hold is placed when the
  // member confirms a bid, because its size depends on the bid (Bidding Terms section 4).
  const checkRequirements = useCallback(async () => {
    setStep({ kind: "loading" });
    const { data, error } = await getBrowserSupabase().rpc("bidder_status");
    if (error || !isBidderStatus(data)) {
      setStep({ kind: "error", title: "We couldn't check your account", message: "Check your connection and try again." });
      return;
    }
    if (!data.profile_complete) setStep({ kind: "profile" });
    else if (!data.terms_accepted) setStep({ kind: "terms", version: data.current_version });
    else if (data.blocked) {
      // A buyer's premium wasn't paid in time (DECISIONS.md point 12): only an admin can lift this.
      setStep({
        kind: "error",
        title: "Your bidding is blocked",
        message: `${data.blocked_reason ? `${data.blocked_reason} ` : ""}You can't bid until Biddr lifts the block. Contact us if you think this is a mistake.`,
        final: true,
      });
    } else setStep({ kind: "confirm" });
  }, []);
  const checkRequirementsRef = useRef(checkRequirements);
  checkRequirementsRef.current = checkRequirements;

  // Choose the first step each time the modal opens.
  useEffect(() => {
    if (!open) return;
    if (!userId) setStep({ kind: "signin" });
    else void checkRequirements();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const elementsOptions = useMemo(
    () => (step.kind === "hold" ? { clientSecret: step.clientSecret, appearance } : undefined),
    [step],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby="bid-modal-desc"
        onCloseAutoFocus={(e) => {
          if (opener.current?.isConnected) {
            e.preventDefault();
            opener.current.focus();
          }
        }}
      >
        {step.kind === "signin" && (
          <div className="flex flex-col gap-4">
            <DialogTitle>Sign in to bid</DialogTitle>
            <DialogDescription id="bid-modal-desc">
              Sign in or create a free account to bid. It takes a minute.
            </DialogDescription>
            <Button asChild size="lg"><Link href={`/login?next=/auctions/${auction.id}`}>Sign in</Link></Button>
          </div>
        )}

        {step.kind === "loading" && (
          <div className="flex flex-col items-center gap-3 py-10">
            <DialogTitle className="sr-only">Preparing your bid</DialogTitle>
            <Loader2 className="size-6 animate-spin text-mute" aria-hidden />
            <DialogDescription id="bid-modal-desc">Preparing secure card check…</DialogDescription>
          </div>
        )}

        {step.kind === "profile" && (
          <div className="flex flex-col gap-4">
            <DialogTitle>Finish your profile to bid</DialogTitle>
            <DialogDescription id="bid-modal-desc">
              Bidders need a username, full name, country and phone number. Only your username and country are shown
              publicly.
            </DialogDescription>
            <Button asChild size="lg">
              <Link href={`/account/setup?next=${encodeURIComponent(`/auctions/${auction.id}`)}`}>Finish your profile</Link>
            </Button>
          </div>
        )}

        {step.kind === "terms" && (
          <TermsStep
            version={step.version}
            onAccepted={() => setStep({ kind: "confirm" })}
            onRecheck={() => void checkRequirements()}
          />
        )}

        {step.kind === "hold" && elementsOptions && (
          <Elements stripe={stripePromise} options={elementsOptions}>
            <HoldForm
              amountEur={step.amountEur}
              auctionId={auction.id}
              increase={heldEur !== null}
              onAuthorized={() => { props.onHoldChange(step.amountEur); setStep({ kind: "confirm", autoPlace: true }); }}
            />
          </Elements>
        )}

        {step.kind === "confirm" && (
          <ConfirmBid {...props} autoPlace={step.autoPlace} onDone={(result) => { props.onBidPlaced(result); setStep({ kind: "success", result }); }}
            onNeedsCard={(clientSecret, amountEur) => setStep({ kind: "hold", clientSecret, amountEur })}
            onRequirementMissing={() => void checkRequirements()} />
        )}

        {step.kind === "success" && (
          <div className="flex flex-col items-center gap-3 py-6 text-center">
            <CircleCheck className="size-10 text-status-success" aria-hidden />
            <DialogTitle>You have the high bid</DialogTitle>
            <DialogDescription id="bid-modal-desc">
              Your bid of {formatEur(step.result.current_bid)} is in.
              {step.result.extended && " It came in the final two minutes, so the auction now ends 2 minutes later."}
              {" "}We&apos;ll show it here if someone outbids you.
            </DialogDescription>
            {/* Focus lands here so screen readers hear the result straight away. */}
            <Button className="mt-2 w-full" autoFocus onClick={() => onOpenChange(false)}>Back to the car</Button>
          </div>
        )}

        {step.kind === "error" && (
          <div className="flex flex-col gap-4">
            <DialogTitle>{step.title}</DialogTitle>
            <DialogDescription id="bid-modal-desc">{step.message}</DialogDescription>
            {step.final ? (
              <Button autoFocus onClick={() => onOpenChange(false)}>Back to the car</Button>
            ) : (
              <Button autoFocus onClick={() => void checkRequirements()}>Try again</Button>
            )}
          </div>
        )}

        <p className="mt-4 flex items-center justify-center gap-1.5 text-center text-xs text-mute">
          <Lock className="size-3 shrink-0" aria-hidden /> Card details are handled by Stripe. The card hold is refundable.
        </p>
      </DialogContent>
    </Dialog>
  );
}

function HoldForm({ amountEur, auctionId, increase, onAuthorized }: { amountEur: number; auctionId: string; increase: boolean; onAuthorized: () => void }) {
  const stripe = useStripe();
  const elements = useElements();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!stripe || !elements) return;
    setBusy(true);
    setError(null);

    const { error: stripeError, paymentIntent } = await stripe.confirmPayment({
      elements,
      redirect: "if_required",
      confirmParams: { return_url: `${window.location.origin}/auctions/${auctionId}?hold=return` },
    });

    if (stripeError) {
      setBusy(false);
      // Say what Stripe said, and report the underlying error (code and message) to the server log.
      void fetch("/api/stripe/hold/log", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          paymentIntentId: stripeError.payment_intent?.id,
          code: stripeError.code,
          type: stripeError.type,
          declineCode: stripeError.decline_code,
          message: stripeError.message?.slice(0, 500),
        }),
      }).catch(() => undefined);
      const reason = stripeError.message?.trim();
      setError(
        reason
          ? `${reason} Nothing was held.${stripeError.type === "card_error" || stripeError.type === "validation_error" ? " Try again or use another card." : ""}`
          : "The card check didn't go through. Check your connection and try again.",
      );
      return;
    }

    // Manual capture: a successful authorization lands in requires_capture.
    if (paymentIntent?.status === "requires_capture") {
      const res = await fetch("/api/stripe/hold/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paymentIntentId: paymentIntent.id }),
      });
      setBusy(false);
      if (res.ok) onAuthorized();
      else setError("Your card was authorized but we couldn't record it. Close this window and try again; you won't be charged twice.");
      return;
    }

    setBusy(false);
    setError("Your bank didn't approve the hold. Try another card.");
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div>
        <DialogTitle>Confirm your card</DialogTitle>
        <DialogDescription id="bid-modal-desc" className="mt-1">
          We place a {formatEur(amountEur)} hold on your card: the buyer&apos;s premium on your bid, plus a small buffer. It is not a charge: the
          hold is released when this auction ends unless you win, in which case it pays the buyer&apos;s premium.
          {increase ? " Your bank may briefly show both the old and new hold." : ""}
        </DialogDescription>
      </div>
      <PaymentElement options={{ layout: "tabs", wallets: { applePay: "auto", googlePay: "auto" } }} />
      {error && <p role="alert" className="text-sm text-signal">{error}</p>}
      <Button type="submit" size="lg" disabled={!stripe || busy}>
        {busy ? <><Loader2 className="animate-spin" aria-hidden /> Checking card…</> : `Place ${formatEur(amountEur)} hold`}
      </Button>
    </form>
  );
}

function ConfirmBid({
  auction, amount, setAmount, heldEur, autoPlace, onDone, onHoldChange, onNeedsCard, onRequirementMissing,
}: BidModalProps & {
  autoPlace?: boolean;
  onDone: (r: PlaceBidResult) => void;
  onNeedsCard: (clientSecret: string, amountEur: number) => void;
  onRequirementMissing: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Bidding Terms section 7: once per auction the bidder confirms that the service starts now and
  // that the right of withdrawal ends when the auction ends. null = still checking.
  const [acked, setAcked] = useState<boolean | null>(autoPlace ? true : null);
  const [ticked, setTicked] = useState(false);
  useEffect(() => {
    if (autoPlace) return;
    let cancelled = false;
    void (async () => {
      const { data } = await getBrowserSupabase()
        .from("legal_acceptances")
        .select("accepted_at")
        .eq("auction_id", auction.id)
        .eq("context", "bidding_withdrawal")
        .limit(1);
      if (!cancelled) setAcked(Boolean(data && data.length > 0));
    })();
    return () => { cancelled = true; };
  }, [autoPlace, auction.id]);
  const minNext = minNextBid(auction);
  const outpaced = amount < minNext; // someone bid while this window was open
  const premium = buyersPremium(amount);

  const covered = holdCovers(heldEur, amount);
  const increasing = !covered && heldEur !== null;
  const holdTarget = holdForBid(amount);

  // Right after the member confirmed the card in the hold step, the bid goes in without another click.
  const autoPlaced = useRef(false);
  useEffect(() => {
    if (autoPlace && !autoPlaced.current) {
      autoPlaced.current = true;
      void placeBid();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** The card hold first (its size depends on this bid), then the bid itself. */
  async function placeBid(forceHold = false) {
    setBusy(true);
    setError(null);
    if (acked !== true) {
      const res = await acknowledgeWithdrawal(auction.id);
      if (!res.ok) {
        setBusy(false);
        setError("We couldn't record your confirmation. Try again.");
        return;
      }
      setAcked(true);
    }
    if (forceHold || !covered) {
      try {
        const res = await fetch("/api/stripe/hold", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ auctionId: auction.id, bidAmount: amount }),
        });
        const body = (await res.json()) as HoldResponse | { error: string; code?: string };
        if (res.status === 403 && "code" in body && (body.code === "PROFILE_INCOMPLETE" || body.code === "TERMS_NOT_ACCEPTED" || body.code === "BIDDING_BLOCKED")) {
          setBusy(false);
          onRequirementMissing();
          return;
        }
        if (!res.ok || "error" in body) {
          setBusy(false);
          setError("error" in body ? body.error : "The card check couldn't start. Try again.");
          return;
        }
        if (body.status === "requires_payment" && body.clientSecret) {
          setBusy(false);
          onNeedsCard(body.clientSecret, body.amountEur);
          return;
        }
        onHoldChange(body.amountEur);
      } catch {
        setBusy(false);
        setError("The card check couldn't start. Check your connection and try again.");
        return;
      }
    }
    const { data, error: rpcError } = await rpcValue<PlaceBidResult>(
      getBrowserSupabase().rpc("place_bid", { p_auction_id: auction.id, p_amount: amount }),
    );
    setBusy(false);

    if (rpcError) {
      if (["HOLD_REQUIRED", "NOT_VERIFIED", "HOLD_TOO_SMALL", "HOLD_RENEWAL_NEEDED"].includes(rpcError.message)) {
        // The hold isn't valid (any more) for this bid: place or renew it and try once more.
        onHoldChange(null);
        if (!forceHold) {
          void placeBid(true);
          return;
        }
      }
      if (rpcError.message === "WITHDRAWAL_ACK_REQUIRED") {
        setAcked(false);
        setTicked(false);
      }
      if (rpcError.message === "PROFILE_INCOMPLETE" || rpcError.message === "TERMS_NOT_ACCEPTED") {
        onRequirementMissing();
        return;
      }
      if (rpcError.message === "BID_TOO_LOW" && rpcError.details) {
        const floor = Number(rpcError.details);
        if (Number.isFinite(floor)) setAmount(floor);
      }
      setError(bidErrorMessage(rpcError.message));
      return;
    }
    if (data) onDone(data);
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <DialogTitle>Confirm your bid</DialogTitle>
        <DialogDescription id="bid-modal-desc" className="mt-1">{auction.title}</DialogDescription>
      </div>

      <div>
        <label htmlFor="modal-bid" className="text-sm text-mute">Bid amount (minimum {formatEur(minNext)})</label>
        <div className="relative mt-1">
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-mute">€</span>
          <Input id="modal-bid" inputMode="numeric" pattern="[0-9]*" className="h-12 pl-7 font-wide text-xl font-black tabular"
            value={amount ? String(amount) : ""} onChange={(e) => setAmount(Number(e.target.value.replace(/\D/g, "")) || 0)}
            aria-invalid={outpaced} aria-describedby={outpaced ? "modal-bid-outpaced" : undefined} />
        </div>
        <div className="mt-2 grid grid-cols-3 gap-2">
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
      </div>

      {outpaced && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-signal/10 p-3 text-sm text-signal">
          <span id="modal-bid-outpaced">A new bid came in. The minimum is now {formatEur(minNext)}.</span>
          <Button size="sm" variant="outline" onClick={() => setAmount(minNext)}>Use {formatEur(minNext)}</Button>
        </div>
      )}

      <dl className="grid gap-1.5 rounded-lg border border-line p-3 text-sm">
        <div className="flex justify-between"><dt className="text-mute">Your bid</dt><dd className="tabular">{formatEur(amount)}</dd></div>
        <div className="flex justify-between">
          <dt className="text-mute">Buyer&apos;s premium (5%, min €350, max €3,500)</dt>
          <dd className="tabular">{formatEur(premium)}</dd>
        </div>
        <div className="flex justify-between border-t border-line pt-1.5 font-bold">
          <dt>Total if you win</dt><dd className="tabular">{formatEur(amount + premium)}</dd>
        </div>
      </dl>

      <p className="text-sm text-mute">
        {covered
          ? `Your card hold of ${formatEur(heldEur ?? 0)} covers this bid.`
          : increasing
            ? `We'll increase your card hold to ${formatEur(holdTarget)}. Your bank may briefly show both the old and new hold.`
            : `We'll hold ${formatEur(holdTarget)} on your card: the buyer's premium on this bid plus a small buffer. It's released when the auction ends unless you win.`}
      </p>

      {acked === false && (
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1 h-4 w-4 shrink-0 accent-signal"
            checked={ticked}
            onChange={(e) => setTicked(e.target.checked)}
          />
          <span>
            I ask Biddr to start its service now and I understand that my right of withdrawal ends when the auction ends (
            <Link href="/terms/bidding" className="underline underline-offset-4 hover:text-signal">Bidding Terms, section 7</Link>).
          </span>
        </label>
      )}

      {error && <p role="alert" className="text-sm text-signal">{error}</p>}

      <Button size="lg" onClick={() => void placeBid()} disabled={busy || outpaced || amount <= 0 || acked === null || (acked === false && !ticked)}>
        {busy ? <><Loader2 className="animate-spin" aria-hidden /> Placing bid…</> : `Place bid of ${formatEur(amount)}`}
      </Button>
      <p className="text-xs text-mute">
        Bids are binding. A bid in the final two minutes adds two minutes to the clock. {PRIVATE_BUYER_NOTE}{" "}
        <Link href="/how-it-works#bidding" className="inline-block py-1 text-chalk underline underline-offset-4 hover:text-signal">
          How bidding works
        </Link>
      </p>
    </div>
  );
}

/** "Before your first bid", inside the bid dialog. */
function TermsStep(props: { version: string; onAccepted: () => void; onRecheck: () => void }) {
  return (
    <BiddingTermsForm
      {...props}
      title={<DialogTitle>Before your first bid</DialogTitle>}
      description={
        <DialogDescription id="bid-modal-desc" className="mt-1">
          How bidding on Biddr works:
        </DialogDescription>
      }
    />
  );
}
