"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Status = { kind: "idle" } | { kind: "sending" } | { kind: "success" } | { kind: "error"; message: string };

/**
 * The launch list form (DECISIONS.md point 44). Works without leaving the page; the result is announced in a polite live
 * region. "website" is the honeypot: hidden from people and from the tab order, so only a bot fills it.
 */
export function LaunchSignupForm() {
  const [email, setEmail] = useState("");
  const [website, setWebsite] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (status.kind === "sending") return;
    setStatus({ kind: "sending" });
    try {
      const res = await fetch("/api/launch-signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, website }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (res.ok && data.ok) {
        setEmail("");
        setStatus({ kind: "success" });
      } else {
        setStatus({ kind: "error", message: data.error ?? "Something went wrong. Please try again." });
      }
    } catch {
      setStatus({ kind: "error", message: "We could not reach the site. Check your connection and try again." });
    }
  }

  const failed = status.kind === "error";
  return (
    <form onSubmit={submit} noValidate className="mt-8 text-left">
      <label htmlFor="notify-email" className="block text-sm font-semibold">
        Email address
      </label>
      <div className="mt-2 flex flex-col gap-3 sm:flex-row">
        <Input
          id="notify-email"
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          required
          maxLength={254}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          aria-invalid={failed || undefined}
          aria-describedby="notify-note notify-status"
          placeholder="you@example.com"
          className="h-12 shrink-0 text-base sm:flex-1"
        />
        <Button type="submit" size="lg" disabled={status.kind === "sending"} className="sm:w-auto">
          {status.kind === "sending" ? "Sending…" : "Notify me"}
        </Button>
      </div>
      <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label>
          Leave this field empty
          <input type="text" name="website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
        </label>
      </div>
      <div id="notify-status" aria-live="polite" className="min-h-6 pt-3 text-sm">
        {status.kind === "success" ? <p className="font-semibold text-status-success">Thanks! We&apos;ll email you when Biddr opens.</p> : null}
        {failed ? <p className="font-semibold text-status-danger">{status.message}</p> : null}
      </div>
      <p id="notify-note" className="text-sm text-mute">
        We only use your email to tell you when Biddr opens. Unsubscribe anytime.
      </p>
    </form>
  );
}
