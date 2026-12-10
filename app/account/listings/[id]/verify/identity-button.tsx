"use client";
import Link from "next/link";
import { useId, useState } from "react";
import { Loader2, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { verifyIdentity } from "./actions";

/** Starts (or continues) Stripe Identity: the browser goes to Stripe's page and comes back to `returnTo`. */
export function IdentityButton({ label = "Verify your identity", returnTo = "/account/listings" }: { label?: string; returnTo?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const consentId = useId();
  return (
    <div className="space-y-2">
      <label htmlFor={consentId} className="flex min-h-11 items-start gap-3 text-sm">
        <input id={consentId} type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1 size-4 accent-[#FF5A0A]" />
        <span>
          I agree that a selfie of me is compared with my identity document to verify my identity. See the{" "}
          <Link href="/privacy" className="underline underline-offset-4">Privacy Policy</Link>.
        </span>
      </label>
      <Button
        type="button"
        className="min-h-11"
        disabled={busy || !consent}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            const r = await verifyIdentity({ returnTo, selfieConsent: consent });
            if (r.ok && r.url) {
              // Stays busy while the browser goes to Stripe's page.
              window.location.assign(r.url);
              return;
            }
            setError(r.ok ? "The identity check couldn't start. Try again in a moment." : r.error);
          } catch {
            setError("The identity check couldn't start. Try again in a moment.");
          }
          setBusy(false);
        }}
      >
        {busy ? <Loader2 aria-hidden className="animate-spin" /> : <ShieldCheck aria-hidden />}
        {label}
      </Button>
      {error ? (
        <p role="alert" className="text-sm text-signal">
          {error}
        </p>
      ) : null}
    </div>
  );
}
