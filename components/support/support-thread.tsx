"use client";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { LocalDateTime } from "@/components/local-date-time";
import { Button } from "@/components/ui/button";
import type { SupportMessage } from "@/lib/support";
import { ASSISTANT_NOTE } from "@/lib/support-note";
import { cn } from "@/lib/utils";

/**
 * A support conversation with the Biddr team (DECISIONS.md point 19), for the member
 * ("You" / "Biddr team") or for an admin ("Member" / "Biddr team"), with a reply box.
 */
export function SupportThreadView({
  messages,
  viewer,
  memberName,
  closed,
  onReply,
  autoFocus = false,
  transcripts = {},
}: {
  messages: SupportMessage[];
  viewer: "member" | "team";
  memberName: string;
  closed: boolean;
  onReply: (body: string) => Promise<{ ok: true } | { error: string }>;
  /** Puts the cursor in the empty reply box (the link from the assistant). */
  autoFocus?: boolean;
  /** Admins only: for each internal note from the assistant, the chat's lines (absent when it's no longer kept). */
  transcripts?: Record<string, { role: "user" | "assistant"; content: string }[]>;
}) {
  const router = useRouter();
  const id = useId();
  const replyRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (autoFocus && !closed) replyRef.current?.focus();
  }, [autoFocus, closed]);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const who = (m: SupportMessage) => (m.sender_role === "team" ? (viewer === "team" ? "Biddr team (you or another admin)" : "Biddr team") : viewer === "member" ? "You" : memberName);

  return (
    <div className="space-y-4">
      <ol className="space-y-3" data-support-messages>
        {messages.map((m) => (
          <li
            key={m.id}
            data-sender={m.sender_role}
            className={cn(
              "rounded-lg border px-3 py-2 text-sm",
              m.internal ? "border-dashed border-line bg-asphalt/40" : m.sender_role === "team" ? "border-signal/40 bg-signal/5" : "border-line bg-panel",
            )}
          >
            {m.internal ? (
              <>
                <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs text-mute">
                  <span className="font-semibold text-chalk">{ASSISTANT_NOTE}</span>
                  <LocalDateTime iso={m.created_at} />
                </p>
                <p className="mt-1 text-xs text-mute">Internal note: only admins see this.</p>
                {transcripts[m.id] ? (
                  <details className="mt-2">
                    <summary className="min-h-11 cursor-pointer py-2 font-semibold underline underline-offset-4 hover:text-signal">Assistant conversation</summary>
                    {transcripts[m.id]!.length ? (
                      <ol className="mt-2 space-y-2" data-assistant-transcript>
                        {transcripts[m.id]!.map((line, i) => (
                          <li key={i}>
                            <p className="text-xs font-semibold text-mute">{line.role === "user" ? "Member" : "Assistant"}</p>
                            <p className="whitespace-pre-wrap break-words">{line.content}</p>
                          </li>
                        ))}
                      </ol>
                    ) : (
                      <p className="mt-2 text-mute">No messages in this conversation.</p>
                    )}
                  </details>
                ) : (
                  <p className="mt-2 text-mute">The assistant conversation is no longer available.</p>
                )}
              </>
            ) : (
              <>
                <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs text-mute">
                  <span className="font-semibold text-chalk">{who(m)}</span>
                  <LocalDateTime iso={m.created_at} />
                </p>
                <p className="mt-1 whitespace-pre-wrap break-words">{m.body}</p>
              </>
            )}
          </li>
        ))}
      </ol>

      {closed && viewer === "member" ? (
        <p className="text-sm text-mute">This conversation is closed. For something new, ask the assistant and follow its link to contact the team.</p>
      ) : (
        <form
          className="space-y-2"
          onSubmit={async (e) => {
            e.preventDefault();
            const text = body.trim();
            if (!text) return setError("Write a message first.");
            setBusy(true);
            setError(null);
            const r = await onReply(text);
            setBusy(false);
            if ("error" in r) return setError(r.error);
            setBody("");
            setSent(true);
            router.refresh();
          }}
        >
          <label htmlFor={`${id}-reply`} className="block text-sm font-semibold">
            {viewer === "team" ? "Reply as Biddr team" : "Your reply"}
          </label>
          <textarea
            id={`${id}-reply`}
            ref={replyRef}
            rows={4}
            maxLength={4000}
            value={body}
            onChange={(e) => {
              setBody(e.target.value);
              setSent(false);
            }}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-error` : undefined}
            className="block w-full rounded-md border border-field bg-asphalt px-3 py-2 text-sm text-chalk focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal"
          />
          {error ? (
            <p id={`${id}-error`} role="alert" className="text-sm text-status-danger">
              {error}
            </p>
          ) : null}
          <p role="status" className="text-sm">
            {sent ? "Sent." : ""}
          </p>
          <Button type="submit" className="min-h-11" disabled={busy}>
            {busy ? <Loader2 aria-hidden className="animate-spin" /> : null}
            Send
          </Button>
        </form>
      )}
    </div>
  );
}
