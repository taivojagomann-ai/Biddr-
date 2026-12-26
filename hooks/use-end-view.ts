"use client";
import { useRef } from "react";
import { useSearchParams } from "next/navigation";
import { useCountdown, useServerNow } from "@/hooks/use-server-clock";
import { endView, endViewPreview, type EndView } from "@/lib/auction-end";
import { isProduction } from "@/lib/env";
import type { Auction } from "@/lib/types";

/** The panel's end-of-auction state, driven by the server's end time and the server-corrected clock (DECISIONS.md point 45). */
export function useEndView(auction: Auction, userId: string | null, initialNow: number, preview: boolean): EndView {
  const { remaining } = useCountdown(auction.status === "live" ? auction.ends_at : null, initialNow);
  const params = useSearchParams();
  const now = useServerNow(initialNow);
  const started = useRef(now);
  // Staging and development only: ?endview=ring|red|closed shows the last-minute states without waiting (see endViewPreview).
  const demo = endViewPreview(params.get("endview"), params.get("seconds"), isProduction());
  if (demo !== null && auction.status === "live" && !preview) {
    return endView({ ...auction, paused_at: null, ends_at: auction.ends_at ?? new Date(now).toISOString() }, userId, preview, Math.max(0, demo * 1000 - (now - started.current)));
  }
  return endView(auction, userId, preview, remaining);
}
