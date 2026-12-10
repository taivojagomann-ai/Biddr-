"use client";
import { useId, useState } from "react";
import { Flag } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { LISTING_REPORT_MAX, LISTING_REPORT_MIN, LISTING_REPORT_REASONS, type ListingReportReason } from "@/lib/listing-reports";

/**
 * "Report this listing" (Terms and Conditions section 14): a disclosure with a reason, an explanation and, for
 * visitors who aren't signed in, an email address for our decision.
 */
export function ReportListing({ auctionId, signedIn }: { auctionId: string; signedIn: boolean }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<ListingReportReason | "">("");
  const [explanation, setExplanation] = useState("");
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ field: string; message: string } | null>(null);
  const [sent, setSent] = useState(false);
  const panelId = useId();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!reason) {
      setError({ field: "reason", message: "Choose what's wrong with the listing." });
      return;
    }
    setPending(true);
    setError(null);
    const res = await fetch("/api/listing-reports", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ auctionId, reason, explanation, ...(signedIn ? {} : { email }) }),
    }).catch(() => null);
    setPending(false);
    const body = (await res?.json().catch(() => null)) as { ok?: boolean; error?: string; field?: string } | null;
    if (res?.ok && body?.ok) {
      setSent(true);
      return;
    }
    setError({ field: body?.field ?? "", message: body?.error ?? "We couldn't send the report. Check your connection and try again." });
  }

  return (
    <div className="text-sm">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex min-h-11 items-center gap-1.5 text-mute underline underline-offset-4 hover:text-chalk"
      >
        <Flag aria-hidden className="size-4" />
        Report this listing
      </button>
      <div id={panelId} hidden={!open} className="mt-2">
        {sent ? (
          <p role="status" className="rounded-md border border-line bg-panel p-3">
            Thank you. We&apos;ll review your report and email you our decision.
          </p>
        ) : (
          <form onSubmit={submit} className="space-y-4 rounded-lg border border-line bg-panel p-4">
            <fieldset>
              <legend className="font-semibold">What&apos;s wrong with this listing?</legend>
              <div className="mt-2 space-y-1">
                {LISTING_REPORT_REASONS.map((r) => (
                  <label key={r.value} className="flex min-h-11 items-center gap-3">
                    <input type="radio" name={`reason-${auctionId}`} value={r.value} checked={reason === r.value} onChange={() => setReason(r.value)} className="size-4 accent-[#FF5A0A]" />
                    {r.label}
                  </label>
                ))}
              </div>
              {error?.field === "reason" ? <p role="alert" className="mt-1 text-xs font-medium text-signal">{error.message}</p> : null}
            </fieldset>
            <div>
              <label htmlFor={`${panelId}-text`} className="block font-semibold">Explain what you found</label>
              <p id={`${panelId}-hint`} className="mt-0.5 text-xs text-mute">At least {LISTING_REPORT_MIN} characters. Say where in the listing and why you think it is a problem.</p>
              <Textarea id={`${panelId}-text`} aria-describedby={`${panelId}-hint`} value={explanation} onChange={(e) => setExplanation(e.target.value)} rows={4} maxLength={LISTING_REPORT_MAX} aria-invalid={error?.field === "explanation" ? true : undefined} />
              {error?.field === "explanation" ? <p role="alert" className="mt-1 text-xs font-medium text-signal">{error.message}</p> : null}
            </div>
            {signedIn ? (
              <p className="text-xs text-mute">We&apos;ll email our decision to your account address.</p>
            ) : (
              <div>
                <label htmlFor={`${panelId}-email`} className="block font-semibold">Your email</label>
                <p id={`${panelId}-email-hint`} className="mt-0.5 text-xs text-mute">Only used to tell you our decision.</p>
                <Input id={`${panelId}-email`} type="email" autoComplete="email" aria-describedby={`${panelId}-email-hint`} value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={error?.field === "email" ? true : undefined} />
                {error?.field === "email" ? <p role="alert" className="mt-1 text-xs font-medium text-signal">{error.message}</p> : null}
              </div>
            )}
            {error && !["reason", "explanation", "email"].includes(error.field) ? <p role="alert" className="text-xs font-medium text-signal">{error.message}</p> : null}
            <Button type="submit" disabled={pending}>
              {pending ? "Sending…" : "Send report"}
            </Button>
          </form>
        )}
      </div>
    </div>
  );
}
