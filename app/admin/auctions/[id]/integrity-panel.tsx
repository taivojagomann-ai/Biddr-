"use client";
import { useEffect, useState } from "react";
import { ActionMessage, FieldNote, useAdminAction } from "./action-feedback";
import { Label } from "./section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { VOID_REASONS } from "@/lib/integrity-shared";
import { cancelBidAction, voidResultAction } from "./integrity-actions";

const SELECT = "min-h-11 w-full rounded-md border border-line bg-ink px-3 text-sm";

function ReasonFields({ idPrefix, reason, setReason, note, setNote, fe }: { idPrefix: string; reason: string; setReason: (v: string) => void; note: string; setNote: (v: string) => void; fe: Record<string, string> }) {
  return (
    <>
      <div>
        <Label htmlFor={`${idPrefix}-reason`}>Reason (Terms section 13)</Label>
        <select id={`${idPrefix}-reason`} className={SELECT} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={fe.reason ? true : undefined}>
          <option value="">Choose a reason</option>
          {Object.entries(VOID_REASONS).map(([k, text]) => (
            <option key={k} value={k}>
              {text.charAt(0).toUpperCase() + text.slice(1)}
            </option>
          ))}
        </select>
        <FieldNote error={fe.reason} />
      </div>
      <div>
        <Label htmlFor={`${idPrefix}-note`}>Message (the people affected see it)</Label>
        <Input id={`${idPrefix}-note`} value={note} onChange={(e) => setNote(e.target.value)} aria-invalid={fe.note ? true : undefined} />
        <FieldNote error={fe.note} />
      </div>
    </>
  );
}

const BID_CANCELLED_EVENT = "biddr:bid-cancelled";

/**
 * The confirmation after a bid is cancelled. It lives in the Bids section, not in the cancelled bid's own row: the
 * page reloads its data after the action and that row disappears, which took its message with it (a flash the admin
 * could miss, and a flaky e2e test).
 */
export function BidCancelledNotice() {
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    const onCancelled = (e: Event) => setMessage((e as CustomEvent<string>).detail);
    window.addEventListener(BID_CANCELLED_EVENT, onCancelled);
    return () => window.removeEventListener(BID_CANCELLED_EVENT, onCancelled);
  }, []);
  if (!message) return null;
  return (
    <p role="status" className="mb-3 text-sm text-status-success">
      {message}
    </p>
  );
}

/** Cancel one bid on a live auction. */
export function CancelBidForm({ bidId, bidder, amountLabel }: { bidId: string; bidder: string; amountLabel: string }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const { run, pending, result, fieldErrors: fe } = useAdminAction();
  return (
    <div className="mt-1">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} aria-label={`Cancel this bid of ${amountLabel} by ${bidder}`} className="min-h-11 text-xs underline underline-offset-4 hover:text-signal">
        Cancel this bid
      </button>
      {open ? (
        <form
          className="mt-2 grid gap-3 rounded-md border border-line bg-ink p-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run(cancelBidAction, { bidId, reason, note }).then((res) => {
              if (res.ok) window.dispatchEvent(new CustomEvent(BID_CANCELLED_EVENT, { detail: res.message }));
            });
          }}
        >
          <ReasonFields idPrefix={`cancel-${bidId}`} reason={reason} setReason={setReason} note={note} setNote={setNote} fe={fe} />
          <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
            <Button type="submit" variant="outline" disabled={pending}>
              {pending ? "Cancelling…" : "Cancel the bid and tell the bidder"}
            </Button>
            {/* Success is shown by BidCancelledNotice (this row goes away); only errors show here. */}
            <ActionMessage result={result && !result.ok ? result : null} />
          </div>
        </form>
      ) : null}
    </div>
  );
}

/** Declare a finished auction's result void (no sale contract arises). */
export function VoidResultForm({ auctionId }: { auctionId: string }) {
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [relist, setRelist] = useState(false);
  const { run, pending, result, fieldErrors: fe } = useAdminAction();
  return (
    <form
      className="mt-3 grid gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        void run(voidResultAction, { auctionId, reason, note, relist });
      }}
    >
      <ReasonFields idPrefix="void" reason={reason} setReason={setReason} note={note} setNote={setNote} fe={fe} />
      <label className="flex min-h-11 items-center gap-3 text-sm sm:col-span-2">
        <input type="checkbox" checked={relist} onChange={(e) => setRelist(e.target.checked)} className="size-4 accent-[#FF5A0A]" />
        Also create a new draft from this listing, to review and schedule again
      </label>
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <Button type="submit" variant="outline" disabled={pending}>
          {pending ? "Saving…" : "Declare the result void"}
        </Button>
        <ActionMessage result={result} />
      </div>
    </form>
  );
}
