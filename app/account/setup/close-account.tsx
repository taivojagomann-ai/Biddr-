"use client";
import { useEffect, useRef, useState } from "react";
import { useFormState, useFormStatus } from "react-dom";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { CLOSURE_BLOCKER_TEXT, CLOSURE_OTHER_REQUESTS, type ClosureBlocker } from "@/lib/account-closure-shared";
import { closeMyAccount, type CloseAccountState } from "./close-actions";

function Confirm() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending} className="bg-[#b91c1c] text-chalk hover:bg-[#991b1b] active:bg-[#7f1d1d]">
      {pending ? <Loader2 aria-hidden className="animate-spin" /> : null}
      Close my account
    </Button>
  );
}

/** "Close your account" (Terms 19): the reasons it can't be closed yet, or a confirmation dialog. */
export function CloseAccount({ username, blockers }: { username: string; blockers: ClosureBlocker[] }) {
  const [open, setOpen] = useState(false);
  const [state, action] = useFormState<CloseAccountState, FormData>(closeMyAccount, {});
  const shown = state.blockers?.length ? state.blockers : blockers;
  const errorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (state.error) errorRef.current?.focus();
  }, [state.error]);

  return (
    <section id="close-account" aria-labelledby="close-account-heading" className="mt-10 border-t border-line pt-6">
      <h2 id="close-account-heading" className="text-sm font-semibold">
        Close your account
      </h2>
      <p className="mt-1 text-sm text-mute">
        Closing removes your name, phone number, saved cards and drafts. Invoices and receipts are kept without your name, as the law
        requires. You can&apos;t undo it.
      </p>
      {shown.length ? (
        <div data-close-blockers="" className="mt-3 rounded-lg border border-line bg-asphalt/50 p-4 text-sm">
          <p className="font-semibold">You can&apos;t close your account yet:</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {shown.map((b) => (
              <li key={b}>{CLOSURE_BLOCKER_TEXT[b] ?? b}</li>
            ))}
          </ul>
          <p className="mt-3 text-mute">{CLOSURE_OTHER_REQUESTS}</p>
        </div>
      ) : (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button type="button" variant="outline" className="mt-3">
              Close your account
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogTitle className="pr-8">Close your account?</DialogTitle>
            <DialogDescription asChild>
              <div className="mt-2 space-y-2 text-sm text-mute">
                <p>You&apos;ll be signed out and can&apos;t sign in to this account again. Your drafts are deleted. Your bids and ended listings stay under an anonymous name.</p>
                <p>We&apos;ll email a confirmation to your address.</p>
              </div>
            </DialogDescription>
            <form action={action} className="mt-4 space-y-3">
              <div>
                <label htmlFor="close-confirm" className="mb-1.5 block text-sm font-semibold">
                  Type your username ({username}) to confirm
                </label>
                <Input id="close-confirm" name="confirm" autoComplete="off" autoCapitalize="none" spellCheck={false} required />
              </div>
              {state.error ? (
                <p ref={errorRef} tabIndex={-1} role="alert" className="text-sm text-signal">
                  {state.error}
                </p>
              ) : null}
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Confirm />
              </div>
            </form>
          </DialogContent>
        </Dialog>
      )}
      {shown.length === 0 ? <p className="mt-2 text-xs text-mute">{CLOSURE_OTHER_REQUESTS}</p> : null}
    </section>
  );
}
