"use client";
import { useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { acceptCurrentLegal } from "@/app/legal/actions";

/** Pages where the dialog stays out of the way, so the texts can be read before accepting. */
// Pages where the dialog would be in the way: the texts themselves, sign-in, and profile setup (which has its own box).
const READABLE = ["/terms", "/privacy", "/auth", "/account/setup"];

/** Asks the member to accept a changed Terms and Conditions or Privacy Policy. Can't be closed without accepting. */
export function ReacceptDialog({ docs }: { docs: ("terms" | "privacy")[] }) {
  const pathname = usePathname();
  const router = useRouter();
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (READABLE.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return null;

  const names = docs.map((d) => (d === "terms" ? "Terms and Conditions" : "Privacy Policy")).join(" and ");

  function accept() {
    setError(null);
    start(async () => {
      const res = await acceptCurrentLegal();
      if (res.ok) router.refresh();
      else setError("We couldn't save your acceptance. Check your connection and try again.");
    });
  }

  return (
    <Dialog open onOpenChange={() => undefined}>
      <DialogContent hideClose onEscapeKeyDown={(e) => e.preventDefault()} onPointerDownOutside={(e) => e.preventDefault()} onInteractOutside={(e) => e.preventDefault()}>
        <DialogTitle>Updated {names}</DialogTitle>
        <DialogDescription className="mt-2">
          We have updated our {names}. Please read {docs.length > 1 ? "them" : "it"} and accept to keep using Biddr.
        </DialogDescription>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">
          {docs.includes("terms") ? (
            <li>
              <a href="/terms" target="_blank" rel="noreferrer" className="underline underline-offset-4 hover:text-signal">
                Terms and Conditions
              </a>
            </li>
          ) : null}
          {docs.includes("privacy") ? (
            <li>
              <a href="/privacy" target="_blank" rel="noreferrer" className="underline underline-offset-4 hover:text-signal">
                Privacy Policy
              </a>
            </li>
          ) : null}
        </ul>
        <label className="mt-4 flex cursor-pointer items-start gap-3 text-sm">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} className="mt-0.5 size-4 shrink-0 accent-[#FF5500]" />
          <span>I have read and accept the {names}.</span>
        </label>
        {error ? (
          <p role="alert" className="mt-3 text-sm text-signal">
            {error}
          </p>
        ) : null}
        <Button type="button" size="lg" className="mt-4 w-full" disabled={!checked || pending} onClick={accept}>
          {pending ? "Saving…" : "Accept and continue"}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
