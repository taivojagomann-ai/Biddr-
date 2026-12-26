// The last minute and the end of an auction, as the page shows them (DECISIONS.md point 45).
// Shared by Server and Client Components: no client directive, no server-only imports.
// The database decides when an auction ends; this only decides what the page shows from the server's clock.
import type { Auction, AuctionStatus } from "@/lib/types";

/** The ring countdown starts at 60 s left, and turns red at 10 s. */
export const RING_MS = 60_000;
export const RED_MS = 10_000;
/** A bid in the last 2 minutes adds 2 minutes (anti-sniping, in place_bid). */
export const EXTENSION_MS = 120_000;

export type PanelPhase = "normal" | "ring" | "red" | "closed";

/** What the bid panel shows for the time left: the usual cell, the ring, the red ring, or "Bidding closed". */
export function panelPhase(remainingMs: number): PanelPhase {
  if (remainingMs <= 0) return "closed";
  if (remainingMs <= RED_MS) return "red";
  if (remainingMs <= RING_MS) return "ring";
  return "normal";
}

/** Share of the last minute still left, 1 at 60 s down to 0 (for the ring). */
export function ringProgress(remainingMs: number): number {
  return Math.min(1, Math.max(0, remainingMs / RING_MS));
}

/** Whole seconds left, rounded up, so the ring never shows 0:00 before the auction has closed. */
export function secondsLeft(remainingMs: number): number {
  return Math.max(0, Math.ceil(remainingMs / 1000));
}

/** m:ss. */
export function formatMmSs(remainingMs: number): string {
  const s = secondsLeft(remainingMs);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The "Time left" cell: "1d 4h" over a day, "5h 12m" under a day, "42m" under an hour, "4:37" under 10 minutes. */
export function formatPanelTime(remainingMs: number): string {
  if (remainingMs <= 0) return "0:00";
  const s = Math.floor(remainingMs / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (remainingMs >= 10 * 60_000) return `${m}m`;
  return formatMmSs(remainingMs);
}

type Timed = { status: AuctionStatus | string; ends_at: string | null; paused_at?: string | null };

/**
 * The end time has passed but the database has not closed the auction yet (it does so once a minute).
 * A paused auction does not end. From this moment the page treats the auction as ended.
 */
export function isPastEnd(a: Timed, now: number): boolean {
  return a.status === "live" && !a.paused_at && a.ends_at !== null && Date.parse(a.ends_at) <= now;
}

/** PostgREST filter that leaves out live auctions whose end time has passed (paused ones stay): for the live lists. */
export function stillRunningFilter(nowIso: string): string {
  return `ends_at.gt.${nowIso},paused_at.not.is.null`;
}

/**
 * What to announce (visually hidden, once each) when the time left goes from `prevMs` to `nextMs`:
 * "1 minute left", "10 seconds left", "Bidding closed". An extension is announced where it is noticed
 * ("Time extended to 2 minutes", in AuctionLive); the result ("You won the auction" / "Auction ended") when the server confirms it.
 */
export function timerAnnouncement(prevMs: number | null, nextMs: number): string | null {
  if (prevMs === null || nextMs > prevMs) return null;
  if (prevMs > 0 && nextMs <= 0) return "Bidding closed";
  if (prevMs > RED_MS && nextMs <= RED_MS) return "10 seconds left";
  if (prevMs > RING_MS && nextMs <= RING_MS) return "1 minute left";
  return null;
}

/**
 * What the bid panel and the phone bar show at the end of an auction:
 * - running: the usual "Time left" (more than 60 s left, or not a live auction at all: upcoming, paused, withdrawn, preview);
 * - ring / red: the last minute, and the last 10 seconds;
 * - closed: the end time has passed, the server has not settled it yet ("Bidding closed", no bid button);
 * - won / result: only once the server has settled it (status sold, reserve not met, ended). The win state needs
 *   the server's word: the client's own timer reaching 0 is never enough.
 */
export type EndView =
  | { kind: "running" }
  | { kind: "ring"; red: boolean; remaining: number; progress: number }
  | { kind: "closed" }
  | { kind: "won" }
  | { kind: "result"; label: "Sold" | "Reserve not met" | "Ended" };

type ViewFields = Pick<Auction, "status" | "is_demo" | "paused_at" | "ends_at" | "leading_bidder_id" | "sold_via" | "price_hidden">;

export function endView(auction: ViewFields, userId: string | null, preview: boolean, remainingMs: number): EndView {
  if (preview) return { kind: "running" };
  if (auction.status === "sold") {
    // Sold after the auction (second chance): the buyer is not the high bidder of the auction itself.
    if (userId && auction.leading_bidder_id === userId && auction.sold_via !== "post_auction" && !auction.price_hidden) return { kind: "won" };
    return { kind: "result", label: "Sold" };
  }
  if (auction.status === "reserve_not_met") return { kind: "result", label: "Reserve not met" };
  if (auction.status === "ended") return { kind: "result", label: "Ended" };
  // Demo auctions count down like real ones (the ring and "Bidding closed" show); they just take no bids.
  if (auction.status !== "live" || auction.paused_at || !auction.ends_at) return { kind: "running" };
  const phase = panelPhase(remainingMs);
  if (phase === "closed") return { kind: "closed" };
  if (phase === "normal") return { kind: "running" };
  return { kind: "ring", red: phase === "red", remaining: remainingMs, progress: ringProgress(remainingMs) };
}

/**
 * A way to see the ring on a test site without waiting for an auction to end: `?endview=ring` (45 s left), `?endview=red`
 * (7 s) or `?endview=closed` on an auction page, optionally with `&seconds=30`. The countdown then runs from that many
 * seconds. Only on staging and development builds (never when `production` is true), and only for a live auction;
 * it changes what is shown, nothing else (no bid is affected). Returns the seconds to count down from, 0 for closed, or null.
 */
export function endViewPreview(value: string | null, seconds: string | null, production: boolean): number | null {
  if (production) return null;
  const given = seconds && /^\d{1,2}$/.test(seconds) ? Math.min(59, Number(seconds)) : null;
  if (value === "ring") return given ?? 45;
  if (value === "red") return Math.min(10, given ?? 7);
  if (value === "closed") return 0;
  return null;
}
