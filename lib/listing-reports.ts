// Reports about a listing (Terms and Conditions section 14, migration 0048).
export type ListingReportReason = "illegal_content" | "stolen_vehicle" | "fraud_or_misleading" | "counterfeit_or_ip" | "other";
export type ListingReportDecision = "no_action" | "listing_removed" | "listing_restricted" | "other_action";

export const LISTING_REPORT_REASONS: { value: ListingReportReason; label: string }[] = [
  { value: "illegal_content", label: "Illegal content" },
  { value: "stolen_vehicle", label: "The vehicle may be stolen" },
  { value: "fraud_or_misleading", label: "The listing looks fraudulent or misleading" },
  { value: "counterfeit_or_ip", label: "Photos or text copied from someone else" },
  { value: "other", label: "Something else" },
];
export const LISTING_REPORT_REASON_LABELS = Object.fromEntries(LISTING_REPORT_REASONS.map((r) => [r.value, r.label])) as Record<ListingReportReason, string>;

export const LISTING_REPORT_DECISIONS: { value: ListingReportDecision; label: string }[] = [
  { value: "no_action", label: "No action needed" },
  { value: "listing_removed", label: "The listing was removed" },
  { value: "listing_restricted", label: "The listing or account was restricted" },
  { value: "other_action", label: "Other action" },
];
export const LISTING_REPORT_DECISION_LABELS = Object.fromEntries(LISTING_REPORT_DECISIONS.map((d) => [d.value, d.label])) as Record<ListingReportDecision, string>;

export const LISTING_REPORT_MIN = 20;
export const LISTING_REPORT_MAX = 2000;
/** At most this many reports per person (or network address) per hour. */
export const LISTING_REPORT_HOURLY_LIMIT = 5;

export interface ListingReportRow {
  id: string;
  auction_id: string;
  reporter_id: string | null;
  reporter_email: string;
  reason: ListingReportReason;
  explanation: string;
  status: "open" | "resolved";
  decision: ListingReportDecision | null;
  decision_note: string | null;
  decided_by: string | null;
  decided_at: string | null;
  reporter_informed_at: string | null;
  created_at: string;
}
