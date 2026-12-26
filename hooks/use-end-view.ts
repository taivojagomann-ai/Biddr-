"use client";
import { useCountdown } from "@/hooks/use-server-clock";
import { endView, type EndView } from "@/lib/auction-end";
import type { Auction } from "@/lib/types";

/** The panel's end-of-auction state, driven by the server's end time and the server-corrected clock (DECISIONS.md point 45). */
export function useEndView(auction: Auction, userId: string | null, initialNow: number, preview: boolean): EndView {
  const { remaining } = useCountdown(auction.status === "live" ? auction.ends_at : null, initialNow);
  return endView(auction, userId, preview, remaining);
}
