"use client";
import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Car, FileText, Search, User } from "lucide-react";
import type { SearchResult } from "@/app/api/admin/search/route";
import { cn } from "@/lib/utils";

const KIND_LABEL: Record<SearchResult["kind"], string> = { user: "Members", auction: "Auctions", invoice: "Invoices" };
const KIND_ICON = { user: User, auction: Car, invoice: FileText } as const;

/**
 * The top bar's search. An ARIA combobox: type, use the arrow keys to move through the results, Enter opens
 * the one in focus, Escape closes the list. Results come from /api/admin/search (admins only).
 */
export function AdminSearch() {
  const router = useRouter();
  const uid = useId();
  const listId = `${uid}-list`;
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [state, setState] = useState<"idle" | "loading" | "done" | "error">("idle");
  const box = useRef<HTMLDivElement>(null);
  const seq = useRef(0);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setResults([]);
      setState("idle");
      return;
    }
    const mine = ++seq.current;
    setState("loading");
    const t = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/admin/search?q=${encodeURIComponent(q)}`, { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as { results: SearchResult[] };
        if (mine !== seq.current) return;
        setResults(body.results);
        setActive(-1);
        setState("done");
      } catch {
        if (mine === seq.current) setState("error");
      }
    }, 250);
    return () => window.clearTimeout(t);
  }, [query]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  const go = (r: SearchResult) => {
    setOpen(false);
    setQuery("");
    router.push(r.href);
  };
  const showList = open && query.trim().length >= 2;
  const optionId = (i: number) => `${uid}-opt-${i}`;

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      if (open) {
        e.preventDefault();
        setOpen(false);
      }
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!results.length) return;
      e.preventDefault();
      setOpen(true);
      setActive((i) => (e.key === "ArrowDown" ? (i + 1) % results.length : (i - 1 + results.length) % results.length));
      return;
    }
    if (e.key === "Enter" && showList && active >= 0 && results[active]) {
      e.preventDefault();
      go(results[active]);
    }
  };

  // Group the results by kind, keeping one running index for the keyboard.
  const groups = (["user", "auction", "invoice"] as const).map((kind) => ({
    kind,
    items: results.map((r, index) => ({ r, index })).filter((x) => x.r.kind === kind),
  })).filter((g) => g.items.length);

  return (
    <div ref={box} className="relative w-full" role="search">
      <label htmlFor={`${uid}-input`} className="sr-only">
        Search members, auctions and invoices
      </label>
      <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-mute" />
      <input
        id={`${uid}-input`}
        type="search"
        role="combobox"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={showList && active >= 0 ? optionId(active) : undefined}
        autoComplete="off"
        spellCheck={false}
        value={query}
        placeholder="Search members, auctions, invoices"
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        className="h-10 w-full rounded-md border border-field bg-asphalt pl-9 pr-3 text-sm text-chalk placeholder:text-mute focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal [@media(pointer:coarse)]:h-11"
      />
      <p className="sr-only" role="status" aria-live="polite">
        {showList && state === "done" ? (results.length ? `${results.length} results` : "No results") : ""}
      </p>
      <div
        id={listId}
        role="listbox"
        aria-label="Search results"
        hidden={!showList}
        className="absolute left-0 right-0 top-full z-50 mt-1 max-h-[70dvh] overflow-y-auto rounded-md border border-line bg-panel py-1 shadow-2xl"
      >
        {state === "loading" ? <p className="px-3 py-2 text-sm text-mute">Searching…</p> : null}
        {state === "error" ? <p className="px-3 py-2 text-sm text-signal">Search failed. Try again.</p> : null}
        {state === "done" && results.length === 0 ? <p className="px-3 py-2 text-sm text-mute">No matches.</p> : null}
        {state === "done"
          ? groups.map((g) => (
              <div key={g.kind} role="group" aria-label={KIND_LABEL[g.kind]}>
                <p aria-hidden className="px-3 pb-1 pt-2 text-xs font-bold uppercase tracking-wider text-mute">
                  {KIND_LABEL[g.kind]}
                </p>
                {g.items.map(({ r, index }) => {
                  const Icon = KIND_ICON[r.kind];
                  return (
                    <div
                      key={`${r.kind}-${r.id}`}
                      id={optionId(index)}
                      role="option"
                      aria-selected={index === active}
                      onMouseEnter={() => setActive(index)}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => go(r)}
                      className={cn(
                        "flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 text-sm",
                        index === active ? "bg-line text-chalk" : "text-chalk",
                      )}
                    >
                      <Icon aria-hidden className="size-4 shrink-0 text-mute" />
                      <span className="min-w-0">
                        <span className="block truncate font-semibold">{r.title}</span>
                        {r.detail ? <span className="block truncate text-xs text-mute">{r.detail}</span> : null}
                      </span>
                    </div>
                  );
                })}
              </div>
            ))
          : null}
      </div>
    </div>
  );
}
