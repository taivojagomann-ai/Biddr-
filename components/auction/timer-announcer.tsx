"use client";
import { useEffect, useRef, useState } from "react";
import { useCountdown } from "@/hooks/use-server-clock";
import { timerAnnouncement } from "@/lib/auction-end";

/**
 * The visually hidden live status of the countdown (DECISIONS.md point 45). It says only: "1 minute left", "10 seconds left",
 * "Time extended to 2 minutes" and "Bidding closed". The result ("You won the auction" / "Auction ended") is announced by
 * AuctionLive once the server confirms it. The ring and the numbers themselves are aria-hidden.
 */
export function TimerAnnouncer({ endsAt, live, initialNow }: { endsAt: string | null; live: boolean; initialNow: number }) {
  const { remaining } = useCountdown(live ? endsAt : null, initialNow);
  const [text, setText] = useState("");
  const prevRemaining = useRef<number | null>(null);
  const prevEnd = useRef<string | null>(endsAt);

  useEffect(() => {
    if (!live) {
      prevRemaining.current = null;
      return;
    }
    // A new, later end time while the auction is live is a late bid's extension.
    if (prevEnd.current && endsAt && Date.parse(endsAt) > Date.parse(prevEnd.current)) {
      prevEnd.current = endsAt;
      prevRemaining.current = remaining;
      setText("Time extended to 2 minutes");
      return;
    }
    prevEnd.current = endsAt;
    const note = timerAnnouncement(prevRemaining.current, remaining);
    prevRemaining.current = remaining;
    if (note) setText(note);
  }, [live, endsAt, remaining]);

  return (
    <p role="status" aria-live="polite" data-timer-status className="sr-only">
      {text}
    </p>
  );
}
