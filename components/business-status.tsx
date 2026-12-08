import { StatusIcon, STATUS_TEXT_CLASS, type StatusKind } from "@/components/status-icon";
import { LocalDateTime } from "@/components/local-date-time";
import { BUSINESS_STATUS_LABEL, type BusinessStatus } from "@/lib/business";
import { cn } from "@/lib/utils";

/**
 * The business profile's status, with the same icons and colours as every other status on
 * Biddr (DECISIONS.md point 18): Checked by Biddr = passed, waiting for the check = waiting,
 * Needs changes = needs attention. The words always sit next to the icon.
 */
export const BUSINESS_STATUS_KIND: Record<BusinessStatus, StatusKind> = {
  checked: "passed",
  not_checked: "waiting",
  needs_changes: "attention",
};

/** Icon and coloured status text on one line (the same line as Identity's "Verified"). */
export function BusinessStatusLine({ status, className, plain = false }: { status: BusinessStatus; className?: string; plain?: boolean }) {
  const kind = BUSINESS_STATUS_KIND[status];
  return (
    <span data-business-status={status} className={cn("inline-flex items-center gap-2 font-semibold", STATUS_TEXT_CLASS[kind], className)}>
      <StatusIcon kind={kind} className="size-5" />
      <span>
        {plain ? null : <span className="sr-only">Business profile status: </span>}
        {BUSINESS_STATUS_LABEL[status]}
      </span>
    </span>
  );
}

/** The profile block: the status line and a plain sentence under it, laid out like Identity. */
export function BusinessStatusBlock({
  status, company, checkedAt, reason,
}: { status: BusinessStatus; company: string; checkedAt: string | null; reason: string | null }) {
  return (
    <div className="space-y-1 text-sm">
      <p>
        <BusinessStatusLine status={status} />
      </p>
      {status === "checked" ? (
        <p>
          {company} was checked
          {checkedAt ? (
            <>
              {" "}on <LocalDateTime iso={checkedAt} dateOnly />
            </>
          ) : null}
          . Buyers see &quot;Business seller&quot; on your listings.
        </p>
      ) : status === "not_checked" ? (
        <p>We usually check business details within one working day.</p>
      ) : (
        <p>
          {reason ? <>Biddr asks: {reason}{/[.!?]$/.test(reason) ? "" : "."} </> : null}
          Update your details below and save.
        </p>
      )}
    </div>
  );
}
