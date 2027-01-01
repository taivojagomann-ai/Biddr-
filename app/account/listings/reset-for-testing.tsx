"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ConfirmButton } from "@/app/admin/auctions/[id]/confirm-button";
import { clearConfettiMemory } from "@/components/auction/win-confetti";
import { LocalDateTime } from "@/components/local-date-time";
import { Input } from "@/components/ui/input";
import { RESET_CONFIRM, RESET_LABEL, RESET_MINUTES_DEFAULT, RESET_MINUTES_MAX, testResetVisible } from "@/lib/test-reset-guard";

/**
 * Staging only (DECISIONS.md point 52): starts this auction again so the same listing can be tested again.
 * Renders nothing on any other site; the route refuses there too.
 */
export function ResetForTesting({ auctionId, title }: { auctionId: string; title: string }) {
  const router = useRouter();
  const [minutes, setMinutes] = useState(String(RESET_MINUTES_DEFAULT));
  const [error, setError] = useState<string | null>(null);
  const [endsAt, setEndsAt] = useState<string | null>(null);
  if (!testResetVisible(process.env.NEXT_PUBLIC_APP_ENV)) return null;

  async function run(): Promise<boolean> {
    const n = Number(minutes);
    if (!Number.isInteger(n) || n < 1 || n > RESET_MINUTES_MAX) {
      setError(`Choose between 1 and ${RESET_MINUTES_MAX} minutes.`);
      return false;
    }
    setError(null);
    const res = await fetch("/api/staging/reset-auction", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ auctionId, minutes: n }),
    }).catch(() => null);
    const body = (await res?.json().catch(() => null)) as { endsAt?: string; error?: string } | null;
    if (!res?.ok || !body?.endsAt) {
      setError(body?.error ?? "The reset didn't work. Try again.");
      return false;
    }
    setEndsAt(body.endsAt);
    // The winner's confetti is remembered per settlement; forget this browser's memory of the earlier win too.
    clearConfettiMemory(auctionId);
    router.refresh();
    return true;
  }

  return (
    <div data-reset-for-testing className="space-y-2">
      <ConfirmButton
        label={
          <span className="inline-flex items-center gap-2">
            {RESET_LABEL}
            <span className="rounded bg-signal/15 px-1.5 py-0.5 text-[0.65rem] font-bold uppercase tracking-wide text-signal">Test only</span>
            <span className="sr-only">: {title}</span>
          </span>
        }
        size="sm"
        title={`${RESET_LABEL}?`}
        description={<p>{RESET_CONFIRM}</p>}
        confirmLabel="Reset"
        destructive
        onConfirm={run}
      >
        <label className="block text-sm">
          <span className="text-mute">Minutes until it ends</span>
          <Input inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} className="mt-1 max-w-32" />
        </label>
        {error ? (
          <p role="alert" className="mt-3 text-sm text-signal">
            {error}
          </p>
        ) : null}
      </ConfirmButton>
      {endsAt ? (
        <p role="status" className="text-sm">
          Reset done. The auction is live and ends at <LocalDateTime iso={endsAt} />.
        </p>
      ) : null}
    </div>
  );
}
