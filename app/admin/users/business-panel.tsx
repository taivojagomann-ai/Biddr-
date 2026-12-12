"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { BUSINESS_CHECKLIST } from "@/lib/business";
import { ActionMessage, useAdminAction } from "../auctions/[id]/action-feedback";
import { ConfirmButton } from "../auctions/[id]/confirm-button";
import { EMPTY_NOTICE, NoticeFields, noticeReady, type NoticeValue } from "../notice-fields";
import { decideBusinessProfile } from "./business-actions";

/** The admin's checklist and the two decisions for one business profile. */
export function BusinessDecision({ userId, company, initial, status, terminatesAt = null }: { userId: string; company: string; initial: Record<string, boolean>; status: string; terminatesAt?: string | null }) {
  const { run, pending, result } = useAdminAction();
  const [checks, setChecks] = useState<Record<string, boolean>>(Object.fromEntries(BUSINESS_CHECKLIST.map((c) => [c.key, Boolean(initial[c.key])])));
  const [notice, setNotice] = useState<NoticeValue>(EMPTY_NOTICE);
  const [immediate, setImmediate] = useState(false);
  const canEnd = status === "checked" || status === "suspended";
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
          description={<p>This rejects the profile for now, with immediate effect (no 30 days&apos; notice: that only applies when an existing checked account is ended). The seller gets your reason as a statement of reasons by notification and email. Their business listings stay unscheduled until the profile is checked.</p>}
          confirmLabel="Send"
          confirmDisabled={!noticeReady(notice)}
          disabled={pending}
          onConfirm={async () => (await run(decideBusinessProfile, { decision: "needs_changes", userId, category: notice.category, note: notice.note, checklist: checks })).ok}
        >
          <NoticeFields idPrefix={`needs-${userId}`} value={notice} onChange={setNotice} hint="Shown to the seller." />
        </ConfirmButton>
        {status === "checked" ? (
          <ConfirmButton
            label="Suspend"
            ariaLabel={`Suspend: ${company}`}
            destructive
            title={`Suspend ${company}?`}
            description={<p>Temporary suspension takes effect at once, with a statement of reasons (no 30 days&apos; notice). Business listings can&apos;t be scheduled until you mark the profile as checked again.</p>}
            confirmLabel="Suspend account"
            confirmDisabled={!noticeReady(notice)}
            disabled={pending}
            onConfirm={async () => (await run(decideBusinessProfile, { decision: "suspend", userId, category: notice.category, note: notice.note })).ok}
          >
            <NoticeFields idPrefix={`suspend-${userId}`} value={notice} onChange={setNotice} hint="Shown to the seller." />
          </ConfirmButton>
        ) : null}
        {canEnd ? (
          <ConfirmButton
            label="End account"
            ariaLabel={`End account: ${company}`}
            destructive
            title={`End the business account of ${company}?`}
            description={
              <p>
                {immediate
                  ? "The account ends now. Use this only when the law requires immediate action or the seller has repeatedly or seriously breached the Terms."
                  : "The seller gets 30 days' notice (Terms, section 3). The account keeps working until the notice ends, then a daily job ends it."}
              </p>
            }
            confirmLabel={immediate ? "End account now" : "Give 30 days' notice"}
            confirmDisabled={!noticeReady(notice) || (immediate && !["legal_requirement", "breach_of_terms", "manipulation_or_fraud"].includes(notice.category))}
            disabled={pending}
            onConfirm={async () => (await run(decideBusinessProfile, { decision: "terminate", userId, immediate, category: notice.category, note: notice.note })).ok}
          >
            <label className="mb-3 flex min-h-11 items-start gap-2 text-sm">
              <input type="checkbox" checked={immediate} onChange={(e) => setImmediate(e.target.checked)} className="mt-1 h-4 w-4" />
              <span>
                End it at once, without notice
                <span className="block text-xs text-mute">Only with the reason “Legal requirement”, “Breach of the terms” or “Manipulation or fraud”.</span>
              </span>
            </label>
            <NoticeFields idPrefix={`end-${userId}`} value={notice} onChange={setNotice} hint="Shown to the seller." />
          </ConfirmButton>
        ) : null}
      </div>
      {terminatesAt ? <p className="text-sm text-signal">Notice given: the account ends on {terminatesAt.slice(0, 10)}.</p> : null}
      <ActionMessage result={result} />
    </div>
  );
}
