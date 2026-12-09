"use client";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Loader2, MessageCircleQuestion, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  CHAT_ERRORS,
  CHAT_MAX_CHARS,
  CHAT_NOTICE,
  CHAT_STARTERS,
  CHAT_TITLE,
  type ChatErrorCode,
  type ChatEvent,
} from "@/lib/chatbot/config";
import { cn } from "@/lib/utils";
import { ChatText } from "./chat-text";

/** Signed-in members get the "Contact the Biddr team" line from the answer to this question on. */
const CONTACT_AFTER_QUESTIONS = 3;

/** How many questions the member asked before line i. */
function countBefore(lines: Line[], i: number): number {
  return lines.slice(0, i).filter((l) => l.role === "user").length;
}

/** The line at the end of an answer; the link opens the member's support conversation (a route that reuses or creates it). */
function contactLine(chatId: string | null): string {
  const chat = chatId ? `?chat=${chatId}` : "";
  return `Didn't find what you were looking for? [Contact the Biddr team](/account/messages/support/start${chat}).`;
}

type Line = { role: "user" | "assistant"; text: string; error?: boolean };

/** The gap kept between the Help button and whatever it sits above (the footer, a sticky bar), in px. */
const HELP_GAP = 16;

/**
 * Keeps the Help button clear of what sits at the bottom of the screen, as a distance in px
 * from the bottom of the viewport (0 = nothing to clear, so the button sits in the corner).
 * - Sticky bars (the phone bid bar, the sell form's buttons): their measured height.
 * - The footer: while any part of it is in view (IntersectionObserver), its measured height
 *   plus whatever space the page leaves under it (a sticky bar's padding), i.e. exactly where
 *   its top edge is when the page is scrolled to the end. The button therefore always sits
 *   above the footer's top edge, however the footer wraps, and moves once, smoothly, when the
 *   footer comes into view, instead of trailing the scroll.
 * The larger of the two wins.
 */
function useBottomClearance(): number {
  const [offset, setOffset] = useState(0);
  const pathname = usePathname();
  useEffect(() => {
    let frame = 0;
    let footerInView = false;
    const footer = document.querySelector<HTMLElement>("[data-site-footer]");
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        let h = 0;
        document.querySelectorAll<HTMLElement>("[data-sticky-bottom]").forEach((el) => {
          const r = el.getBoundingClientRect();
          if (r.height > 0 && getComputedStyle(el).display !== "none") h = Math.max(h, window.innerHeight - r.top);
        });
        if (footer && footerInView) {
          const r = footer.getBoundingClientRect();
          const under = Math.max(0, document.documentElement.scrollHeight - (r.bottom + window.scrollY));
          h = Math.max(h, r.height + under);
        }
        setOffset(Math.max(0, Math.round(h)));
      });
    };
    measure();
    const mo = new MutationObserver(measure);
    mo.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", measure);
    let io: IntersectionObserver | undefined;
    let ro: ResizeObserver | undefined;
    if (footer) {
      if (typeof IntersectionObserver !== "undefined") {
        io = new IntersectionObserver((entries) => {
          footerInView = entries[entries.length - 1]?.isIntersecting ?? false;
          measure();
        });
        io.observe(footer);
      }
      if (typeof ResizeObserver !== "undefined") {
        ro = new ResizeObserver(measure);
        ro.observe(footer);
      }
    }
    return () => {
      cancelAnimationFrame(frame);
      mo.disconnect();
      io?.disconnect();
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [pathname]);
  return offset;
}

/**
 * The support assistant (DECISIONS.md point 19): a round "Help" button bottom right that
 * opens "Biddr assistant" (a bottom sheet on phones). Answers stream in; when one is
 * complete it's announced politely. Signed-in members get a link to the Biddr team after
 * their third question; signed-out visitors get the support email after a failed answer or on request.
 */
export function ChatWidget({
  signedIn,
  supportEmail,
}: {
  signedIn: boolean;
  supportEmail: string;
}) {
  const pathname = usePathname();
  const offset = useBottomClearance();
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [chatId, setChatId] = useState<string | null>(null);
  const [announce, setAnnounce] = useState("");
  const [showEmail, setShowEmail] = useState(false);
  const [blocked, setBlocked] = useState<ChatErrorCode | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const id = useId();

  useEffect(() => {
    // In a block: newer browsers return a promise from scrollIntoView, which an effect mustn't return.
    void endRef.current?.scrollIntoView({ block: "end" });
  }, [lines]);

  const fail = useCallback(
    (code: ChatErrorCode, message?: string) => {
      const text = message ?? CHAT_ERRORS[code];
      setLines((l) => {
        const last = l[l.length - 1];
        const rest =
          last?.role === "assistant" && !last.text ? l.slice(0, -1) : l;
        return [...rest, { role: "assistant", text, error: true }];
      });
      setAnnounce(text);
      if (!signedIn) setShowEmail(true);
      if (
        code === "unavailable" ||
        code === "turn_limit" ||
        code === "rate_limited"
      )
        setBlocked(code);
      if (code === "not_found") setChatId(null);
    },
    [signedIn],
  );

  async function ask(question: string) {
    const text = question.trim();
    if (!text || busy) return;
    if (text.length > CHAT_MAX_CHARS) return fail("too_long");
    setDraft("");
    setBusy(true);
    setAnnounce("");
    setLines((l) => [
      ...l,
      { role: "user", text },
      { role: "assistant", text: "" },
    ]);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId, message: text }),
      });
      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => null)) as {
          error?: { code?: ChatErrorCode; message?: string };
        } | null;
        fail(body?.error?.code ?? "failed", body?.error?.message);
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let answer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          const raw = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          if (!raw.trim()) continue;
          const e = JSON.parse(raw) as ChatEvent;
          if (e.type === "start") setChatId(e.chatId);
          else if (e.type === "delta") {
            answer += e.text;
            const current = answer;
            setLines((l) => [
              ...l.slice(0, -1),
              { role: "assistant", text: current },
            ]);
          } else if (e.type === "done") {
            // Spoken as plain text: link text without the Markdown around it.
            setAnnounce(
              `${CHAT_TITLE}: ${answer.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\*\*/g, "")}`,
            );
            if (e.turnsLeft === 0) setBlocked("turn_limit");
          } else if (e.type === "error") fail(e.code, e.message);
        }
      }
    } catch {
      fail("failed");
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  }

  if (pathname?.startsWith("/admin")) return null;
  const left = CHAT_MAX_CHARS - draft.length;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {/* The trigger: focus comes back here when the panel closes. */}
      <DialogTrigger asChild>
        <button
          type="button"
          aria-label="Help"
          data-chat-launcher
          style={{ bottom: offset > 0 ? `${offset + HELP_GAP}px` : `calc(${HELP_GAP}px + env(safe-area-inset-bottom))` }}
          className="fixed right-4 z-40 grid size-14 place-items-center rounded-full border border-field bg-signal text-asphalt shadow-lg transition-[bottom] duration-200 ease-out motion-reduce:transition-none hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-chalk focus-visible:ring-offset-2 focus-visible:ring-offset-asphalt"
        >
          <MessageCircleQuestion aria-hidden className="size-6" />
        </button>
      </DialogTrigger>

      <DialogContent
        data-chat-panel
        aria-describedby={`${id}-notice`}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          inputRef.current?.focus();
        }}
        className="flex max-h-[85dvh] flex-col gap-3 p-4 sm:left-auto sm:right-4 sm:top-auto sm:bottom-4 sm:max-h-[min(40rem,85dvh)] sm:max-w-md sm:translate-x-0 sm:translate-y-0"
      >
        <div className="pr-8">
          <DialogTitle>{CHAT_TITLE}</DialogTitle>
          <DialogDescription id={`${id}-notice`} className="mt-1 text-xs">
            {CHAT_NOTICE}
          </DialogDescription>
        </div>

        <div
          className="min-h-[8rem] flex-1 space-y-3 overflow-y-auto rounded-md border border-line bg-asphalt/50 p-3 text-sm"
          data-chat-log
        >
          {lines.length === 0 ? (
            <div>
              <p className="text-mute">
                Ask about bidding, fees, selling or how Biddr works.
              </p>
              <ul className="mt-3 flex flex-col gap-2">
                {CHAT_STARTERS.map((q) => (
                  <li key={q}>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="min-h-11 w-full justify-start text-left"
                      onClick={() => void ask(q)}
                      disabled={busy}
                    >
                      {q}
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            lines.map((l, i) => (
              <div
                key={i}
                data-chat-line={l.role}
                className={cn(
                  "space-y-2 rounded-lg px-3 py-2 leading-relaxed",
                  l.role === "user"
                    ? "ml-8 bg-panel text-chalk"
                    : "mr-4 border border-line",
                  l.error && "border-status-danger/60",
                )}
              >
                <p className="sr-only">
                  {l.role === "user" ? "You:" : `${CHAT_TITLE}:`}
                </p>
                {l.role === "assistant" && !l.text ? (
                  <p className="flex items-center gap-2 text-mute">
                    <Loader2 aria-hidden className="size-4 animate-spin" />{" "}
                    Thinking…
                  </p>
                ) : l.role === "assistant" ? (
                  <ChatText
                    text={
                      signedIn && !l.error && countBefore(lines, i) >= CONTACT_AFTER_QUESTIONS
                        ? `${l.text}\n\n${contactLine(chatId)}`
                        : l.text
                    }
                    onNavigate={() => setOpen(false)}
                  />
                ) : (
                  <p className="whitespace-pre-wrap break-words">{l.text}</p>
                )}
              </div>
            ))
          )}
          <div ref={endRef} />
        </div>

        <p aria-live="polite" className="sr-only" data-chat-announce>
          {announce}
        </p>

        {blocked === "unavailable" || blocked === "turn_limit" ? null : (
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void ask(draft);
            }}
          >
            <div className="min-w-0 flex-1">
              <label htmlFor={`${id}-input`} className="sr-only">
                Your question
              </label>
              <textarea
                id={`${id}-input`}
                ref={inputRef}
                rows={2}
                maxLength={CHAT_MAX_CHARS}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault();
                    void ask(draft);
                  }
                }}
                placeholder="Ask a question…"
                aria-describedby={left < 200 ? `${id}-left` : undefined}
                className="block w-full resize-none rounded-md border border-field bg-asphalt px-3 py-2 text-sm text-chalk placeholder:text-mute focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal"
              />
              {left < 200 ? (
                <p id={`${id}-left`} className="mt-1 text-xs text-mute">
                  {left} characters left
                </p>
              ) : null}
            </div>
            <Button
              type="submit"
              size="icon"
              className="size-11 shrink-0"
              disabled={busy || !draft.trim()}
              aria-label="Send"
            >
              {busy ? (
                <Loader2 aria-hidden className="animate-spin" />
              ) : (
                <Send aria-hidden />
              )}
            </Button>
          </form>
        )}

        {signedIn ? null : (
        <div className="border-t border-line pt-3 text-sm" data-chat-contact>
          {showEmail ? (
            <p>
              Contact us at{" "}
              <a
                href={`mailto:${supportEmail}`}
                className="font-semibold underline underline-offset-4 hover:text-signal"
              >
                {supportEmail}
              </a>
            </p>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-11"
              onClick={() => setShowEmail(true)}
            >
              Contact a person
            </Button>
          )}
        </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
