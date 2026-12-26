"use client";
import { useEffect } from "react";

const COLORS = ["#FF5500", "#FFB38A", "#F4F4F5", "#FACC15"];

/** localStorage key: one celebration per user per auction. */
export const confettiKey = (auctionId: string, userId: string) => `biddr:won:${auctionId}:${userId}`;

/**
 * The winner's confetti (DECISIONS.md point 45), across the whole viewport: a burst from the centre, then 250 ms later one from the
 * left edge (angled up-right) and 400 ms later one from the right edge (angled up-left). Mounted only when the server has
 * confirmed the win. Fires once per user per auction (remembered in localStorage), so a reload does not repeat it, and never
 * with prefers-reduced-motion. On phones the centre burst starts just above the sticky bid bar.
 */
export function WinConfetti({ auctionId, userId }: { auctionId: string; userId: string }) {
  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const key = confettiKey(auctionId, userId);
    try {
      if (window.localStorage.getItem(key)) return;
      window.localStorage.setItem(key, "1");
    } catch {
      /* storage blocked (private mode): fire anyway, it is only a reload that repeats it */
    }
    let cancelled = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    void import("canvas-confetti").then(({ default: confetti }) => {
      if (cancelled) return;
      const bar = document.querySelector<HTMLElement>('[data-sticky-bottom="bid"]');
      const rect = bar?.getBoundingClientRect();
      const phone = Boolean(rect && rect.height > 0 && window.getComputedStyle(bar!).display !== "none");
      const centreY = phone && rect ? Math.max(0.3, (rect.top - 8) / window.innerHeight) : 0.55;
      const base = { colors: COLORS, zIndex: 2000, disableForReducedMotion: true };
      confetti({ ...base, particleCount: 110, spread: 80, startVelocity: 38, origin: { x: 0.5, y: centreY } });
      timers.push(setTimeout(() => confetti({ ...base, particleCount: 60, angle: 60, spread: 70, startVelocity: 45, origin: { x: 0, y: 0.7 } }), 250));
      timers.push(setTimeout(() => confetti({ ...base, particleCount: 60, angle: 120, spread: 70, startVelocity: 45, origin: { x: 1, y: 0.7 } }), 400));
    });
    return () => {
      cancelled = true;
      timers.forEach(clearTimeout);
    };
  }, [auctionId, userId]);
  return null;
}
