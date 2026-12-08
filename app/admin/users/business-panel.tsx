"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { BUSINESS_CHECKLIST } from "@/lib/business";
import { ActionMessage, useAdminAction } from "../auctions/[id]/action-feedback";
import { ConfirmButton } from "../auctions/[id]/confirm-button";
import { decideBusinessProfile } from "./business-actions";

/** The admin's checklist and the two decisions for one business profile. */
export function BusinessDecision({ userId, company, initial }: { userId: string; company: string; initial: Record<string, boolean> }) {
  const { run, pending, result } = useAdminAction();
  const [checks, setChecks] = useState<Record<string, boolean>>(Object.fromEntries(BUSINESS_CHECKLIST.map((c) => [c.key, Boolean(initial[c.key])])));
  const [reason, setReason] = useState("");
  const all = BUSINESS_CHECKLIST.every((c) => checks[c.key]);
  return (
    <div className="mt-3 space-y-3">
      <fieldset className="space-y-1">
        <legend className="text-sm font-semibold">Checklist</legend>
        {BUSINESS_CHECKLIST.map((c) => (
          <label key={c.key} className="flex min-h-11 items-center gap-3 text-sm">
            <input
              type="checkbox"
              checked={checks[c.key]}
              onChange={(e) => setChecks((p) => ({ ...p, [c.key]: e.target.checked }))}
              className="size-5 accent-signal"
            />
            {c.label}
          </label>
        ))}
      </fieldset>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" disabled={pending || !all} onClick={() => void run(decideBusinessProfile, { decision: "checked", userId, checklist: checks })}>
          Mark as checked
        </Button>
        <ConfirmButton
          label="Needs changes"
          ariaLabel={`Needs changes: ${company}`}
          title={`Ask ${company} to change their business profile?`}
          description={<p>The seller sees your reason in their profile and gets a notification. Their business listings stay unscheduled until the profile is checked.</p>}
          confirmLabel="Send"
          confirmDisabled={reason.trim().length < 5}
          disabled={pending}
          onConfirm={async () => (await run(decideBusinessProfile, { decision: "needs_changes", userId, reason, checklist: checks })).ok}
        >
          <label htmlFor={`needs-${userId}`} className="mt-4 block text-sm font-semibold">
            Reason (shown to the seller)
          </label>
          <Textarea id={`needs-${userId}`} value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={1000} className="mt-1.5" />
        </ConfirmButton>
      </div>
      <ActionMessage result={result} />
    </div>
  );
}
