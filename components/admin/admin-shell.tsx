"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { ExternalLink, Menu, X } from "lucide-react";
import type { AdminCounts } from "@/lib/admin-counts";
import { ADMIN_NAV, activeNavKey } from "@/lib/admin-nav";
import { cn } from "@/lib/utils";
import { AdminSearch } from "./admin-search";

type Counts = Pick<AdminCounts, "review" | "checks" | "listingReports" | "business" | "support" | "cancellations">;

/** The counts the badges show; refreshed from the server as the admin moves between pages. */
function useCounts(initial: Counts, refreshKey: string) {
  const [counts, setCounts] = useState<Counts>(initial);
  const [first, setFirst] = useState(true);
  useEffect(() => {
    if (first) {
      setFirst(false);
      return;
    }
    let live = true;
    fetch("/api/admin/counts", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<Counts>) : null))
      .then((c) => {
        if (live && c) setCounts(c);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);
  return counts;
}

function NavList({ counts, activeKey, onNavigate }: { counts: Counts; activeKey: string | null; onNavigate: (href: string) => void }) {
  return (
    <nav aria-label="Admin">
      <ul className="space-y-5">
        {ADMIN_NAV.map((group, gi) => (
          <li key={group.label ?? gi}>
            {group.label ? (
              <p id={`admin-nav-${group.label.toLowerCase()}`} className="mb-1.5 px-3 text-xs font-bold uppercase tracking-[0.14em] text-mute">
                {group.label}
              </p>
            ) : null}
            <ul aria-labelledby={group.label ? `admin-nav-${group.label.toLowerCase()}` : undefined} className="space-y-0.5">
              {group.items.map((item) => {
                const current = item.key === activeKey;
                const n = item.badge ? counts[item.badge].count : 0;
                return (
                  <li key={item.key}>
                    <Link
                      href={item.href}
                      aria-current={current ? "page" : undefined}
                      onClick={() => onNavigate(item.href)}
                      className={cn(
                        "flex min-h-11 items-center justify-between gap-2 rounded-md px-3 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal",
                        current ? "bg-signal font-semibold text-asphalt" : "text-chalk hover:bg-line",
                      )}
                    >
                      <span>{item.label}</span>
                      {n > 0 ? (
                        <span
                          data-badge={item.key}
                          className={cn(
                            "min-w-6 rounded-full px-2 py-0.5 text-center text-xs font-bold tabular",
                            current ? "bg-asphalt text-signal" : "bg-signal text-asphalt",
                          )}
                        >
                          {n}
                          <span className="sr-only"> {n === 1 ? "needs" : "need"} action</span>
                        </span>
                      ) : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/**
 * The admin area's frame (DECISIONS.md point 32): a top bar, the grouped navigation on the left and the
 * page on the right. Under 1024 px the navigation is a drawer opened from the top bar (focus stays inside
 * while it is open, Escape closes it).
 */
export function AdminShell({ adminName, initialCounts, children }: { adminName: string; initialCounts: Counts; children: React.ReactNode }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const [hash, setHash] = useState("");
  const [drawer, setDrawer] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const counts = useCounts(initialCounts, `${pathname}?${params.toString()}`);

  useEffect(() => {
    const read = () => setHash(window.location.hash);
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [pathname, params]);

  const onNavigate = useCallback((href: string) => {
    setHash(href.includes("#") ? `#${href.split("#")[1]}` : "");
    setDrawer(false);
  }, []);
  const activeKey = activeNavKey(pathname ?? "", new URLSearchParams(params.toString()), hash);

  return (
    <div className="min-h-dvh bg-asphalt">
      <a
        href="#admin-content"
        className="sr-only z-[60] rounded-md bg-signal px-4 py-3 font-semibold text-asphalt focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to page content
      </a>
      <header className="sticky top-0 z-40 border-b border-line bg-asphalt pt-safe">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-safe py-2 lg:h-14 lg:flex-nowrap lg:py-0">
          <button
            ref={menuButton}
            type="button"
            onClick={() => setDrawer(true)}
            aria-haspopup="dialog"
            aria-expanded={drawer}
            className="inline-flex size-11 items-center justify-center rounded-md border border-field text-chalk hover:border-chalk focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal lg:hidden"
          >
            <Menu aria-hidden className="size-5" />
            <span className="sr-only">Open admin menu</span>
          </button>
          <Link href="/admin" className="inline-flex min-h-11 items-center gap-2 font-wide text-lg font-extrabold tracking-tight">
            <span>
              Biddr<span className="text-signal">.</span>
            </span>
            <span className="rounded border border-field px-1.5 py-0.5 font-sans text-[0.65rem] font-bold uppercase tracking-[0.14em] text-mute">
              Admin
            </span>
            <span className="sr-only">, dashboard</span>
          </Link>
          <div className="order-last w-full md:order-none md:mx-auto md:max-w-md md:flex-1 lg:max-w-lg">
            <AdminSearch />
          </div>
          <div className="ml-auto flex items-center gap-3 text-sm">
            <Link href="/" className="inline-flex min-h-11 items-center gap-1.5 text-mute hover:text-chalk">
              View site
              <ExternalLink aria-hidden className="size-3.5" />
            </Link>
            <span data-admin-name className="hidden max-w-[12rem] truncate font-semibold sm:inline">
              {adminName}
            </span>
          </div>
        </div>
      </header>

      <div className="lg:flex">
        <aside className="hidden w-[248px] shrink-0 border-r border-line lg:block">
          <div className="sticky top-14 max-h-[calc(100dvh-3.5rem)] overflow-y-auto px-3 py-5">
            <NavList counts={counts} activeKey={activeKey} onNavigate={onNavigate} />
          </div>
        </aside>
        <div id="admin-content" tabIndex={-1} className="min-w-0 flex-1 pb-16 outline-none">
          {children}
        </div>
      </div>

      <DialogPrimitive.Root open={drawer} onOpenChange={setDrawer}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/70 data-[state=open]:animate-in data-[state=open]:fade-in-0 lg:hidden" />
          <DialogPrimitive.Content
            aria-describedby={undefined}
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              menuButton.current?.focus();
            }}
            className="fixed inset-y-0 left-0 z-50 flex w-[min(20rem,88vw)] flex-col pl-[var(--safe-left)] pt-safe pb-inset border-r border-line bg-panel shadow-2xl data-[state=open]:animate-in data-[state=open]:slide-in-from-left lg:hidden"
          >
            <div className="flex items-center justify-between border-b border-line px-4 py-2">
              <DialogPrimitive.Title className="font-wide text-lg font-extrabold">
                Biddr<span className="text-signal">.</span> <span className="font-sans text-xs font-bold uppercase tracking-[0.14em] text-mute">Admin</span>
              </DialogPrimitive.Title>
              <DialogPrimitive.Close className="inline-flex size-11 items-center justify-center rounded-md text-mute hover:text-chalk focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal">
                <X aria-hidden className="size-5" />
                <span className="sr-only">Close menu</span>
              </DialogPrimitive.Close>
            </div>
            <div className="flex-1 overflow-y-auto px-3 py-4">
              <NavList counts={counts} activeKey={activeKey} onNavigate={onNavigate} />
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </div>
  );
}
