"use client";
import { useState } from "react";
import { ActionMessage, FieldNote, useAdminAction } from "@/app/admin/auctions/[id]/action-feedback";
import { Label } from "@/app/admin/auctions/[id]/section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cancelCancellationDraft, issueCancellationInvoice, markCancellationPaid, openCancellationCase, saveCancellationVat, waiveCancellationFee } from "./actions";

const SELECT = "min-h-11 w-full rounded-md border border-line bg-ink px-3 text-sm";

export function OpenCaseForm() {
  const [auctionId, setAuctionId] = useState("");
  const [reason, setReason] = useState("refused_to_sell");
  const [note, setNote] = useState("");
  const { run, pending, result, fieldErrors: fe } = useAdminAction();
  return (
    <form
      className="mt-3 grid gap-4 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        void run(openCancellationCase, { auctionId: auctionId.trim(), reason, note });
      }}
    >
      <div>
        <Label htmlFor="case-auction">Auction ID</Label>
        <Input id="case-auction" value={auctionId} onChange={(e) => setAuctionId(e.target.value)} aria-invalid={fe.auctionId ? true : undefined} />
        <FieldNote error={fe.auctionId} hint="Copy it from the auction's admin page address." />
      </div>
      <div>
        <Label htmlFor="case-reason">Reason</Label>
        <select id="case-reason" className={SELECT} value={reason} onChange={(e) => setReason(e.target.value)}>
          <option value="withdrawn_active">Withdrew an active auction</option>
          <option value="refused_to_sell">Didn&apos;t complete the sale to the winning buyer</option>
          <option value="other">Other</option>
        </select>
      </div>
      <div className="sm:col-span-2">
        <Label htmlFor="case-note">Note (optional, kept on the case)</Label>
        <Input id="case-note" value={note} onChange={(e) => setNote(e.target.value)} aria-invalid={fe.note ? true : undefined} />
        <FieldNote error={fe.note} />
      </div>
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <Button type="submit" disabled={pending}>
          {pending ? "Opening…" : "Open a draft"}
        </Button>
        <ActionMessage result={result} />
      </div>
    </form>
  );
}

export function VatForm({ initial }: { initial: { mode: "car_country" | "fixed"; percent: number } }) {
  const [mode, setMode] = useState(initial.mode);
  const [percent, setPercent] = useState(String(initial.percent));
  const { run, pending, result, fieldErrors: fe } = useAdminAction();
  return (
    <form
      className="mt-3 grid gap-4 sm:grid-cols-3"
      onSubmit={(e) => {
        e.preventDefault();
        void run(saveCancellationVat, { mode, percent });
      }}
    >
      <div>
        <Label htmlFor="vat-mode">VAT on the fee</Label>
        <select id="vat-mode" className={SELECT} value={mode} onChange={(e) => setMode(e.target.value as "car_country" | "fixed")}>
          <option value="car_country">Rate of the country the car is in</option>
          <option value="fixed">One fixed rate</option>
        </select>
      </div>
      <div>
        <Label htmlFor="vat-percent">Fixed rate (%)</Label>
        <Input id="vat-percent" inputMode="decimal" value={percent} onChange={(e) => setPercent(e.target.value)} disabled={mode !== "fixed"} aria-invalid={fe.percent ? true : undefined} />
        <FieldNote error={fe.percent} />
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </Button>
      </div>
      <div className="sm:col-span-3">
        <ActionMessage result={result} />
      </div>
    </form>
  );
}

/** What an admin can do with one case, by its status. */
export function CaseActions({ caseId, status, title }: { caseId: string; status: string; title: string }) {
  const [reference, setReference] = useState("");
  const [kind, setKind] = useState("outside_control");
  const [note, setNote] = useState("");
  const { run, pending, result, fieldErrors: fe } = useAdminAction();
  if (status === "paid" || status === "waived" || status === "cancelled") return null;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        {status === "draft" ? (
          <>
            <Button type="button" disabled={pending} aria-label={`Issue the invoice for ${title}`} onClick={() => void run(issueCancellationInvoice, { caseId })}>
              Issue invoice
            </Button>
            <Button type="button" variant="outline" disabled={pending} aria-label={`Remove the draft for ${title}`} onClick={() => void run(cancelCancellationDraft, { caseId })}>
              Remove draft
            </Button>
          </>
        ) : null}
        {status === "invoiced" ? (
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <Label htmlFor={`ref-${caseId}`}>Payment reference</Label>
              <Input id={`ref-${caseId}`} value={reference} onChange={(e) => setReference(e.target.value)} />
            </div>
            <Button type="button" disabled={pending} aria-label={`Mark the fee for ${title} as paid`} onClick={() => void run(markCancellationPaid, { caseId, reference })}>
              Mark as paid
            </Button>
          </div>
        ) : null}
      </div>
      <fieldset className="grid gap-3 sm:grid-cols-2">
        <legend className="text-xs font-semibold text-mute">No fee payable (Terms 5.6 exception)</legend>
        <div>
          <Label htmlFor={`kind-${caseId}`}>Why</Label>
          <select id={`kind-${caseId}`} className={SELECT} value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="outside_control">Outside the seller&apos;s control (with evidence)</option>
            <option value="buyer_failed">The winning buyer didn&apos;t complete</option>
            <option value="biddr_consent_no_fee">Biddr confirmed in writing: no fee</option>
            <option value="other">Other</option>
          </select>
        </div>
        <div>
          <Label htmlFor={`note-${caseId}`}>Reason (kept on the case)</Label>
          <Input id={`note-${caseId}`} value={note} onChange={(e) => setNote(e.target.value)} aria-invalid={fe.note ? true : undefined} />
          <FieldNote error={fe.note} />
        </div>
        <div className="sm:col-span-2">
          <Button type="button" variant="outline" disabled={pending} aria-label={`Waive the fee for ${title}`} onClick={() => void run(waiveCancellationFee, { caseId, kind, note })}>
            {status === "invoiced" ? "Waive and cancel the invoice" : "Waive the fee"}
          </Button>
        </div>
      </fieldset>
      <ActionMessage result={result} />
    </div>
  );
}
