"use client";
import { useState } from "react";
import { ActionMessage, FieldNote, useAdminAction } from "@/app/admin/auctions/[id]/action-feedback";
import { Label } from "@/app/admin/auctions/[id]/section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LISTING_REPORT_DECISIONS } from "@/lib/listing-reports";
import { resolveListingReport } from "./actions";

export function ResolveForm({ reportId }: { reportId: string }) {
  const [decision, setDecision] = useState("no_action");
  const [note, setNote] = useState("");
  const { run, pending, result, fieldErrors: fe } = useAdminAction();
  return (
    <form
      className="mt-3 grid gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        void run(resolveListingReport, { reportId, decision, note });
      }}
    >
      <div>
        <Label htmlFor={`dec-${reportId}`}>Decision</Label>
        <select id={`dec-${reportId}`} className="min-h-11 w-full rounded-md border border-line bg-ink px-3 text-sm" value={decision} onChange={(e) => setDecision(e.target.value)}>
          {LISTING_REPORT_DECISIONS.map((d) => (
            <option key={d.value} value={d.value}>{d.label}</option>
          ))}
        </select>
      </div>
      <div>
        <Label htmlFor={`note-${reportId}`}>Message to the reporter</Label>
        <Input id={`note-${reportId}`} value={note} onChange={(e) => setNote(e.target.value)} aria-invalid={fe.note ? true : undefined} />
        <FieldNote error={fe.note} hint="Sent by email with the decision. Remove or restrict the listing itself on its admin page." />
      </div>
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Resolve and email the reporter"}</Button>
        <ActionMessage result={result} />
      </div>
    </form>
  );
}
