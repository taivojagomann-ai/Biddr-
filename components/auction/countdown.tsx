"use client";
import { useCountdown } from "@/hooks/use-server-clock";
import { formatCountdown } from "@/lib/format";
import { formatPanelTime } from "@/lib/auction-end";
import { cn } from "@/lib/utils";
import type { AuctionStatus } from "@/lib/types";

interface CountdownProps {
  endsAt: string | null;
  startsAt?: string | null;
  status: AuctionStatus;
  initialNow: number;
  className?: string;
  /** The result was declared void (status is withdrawn). */
  voided?: string | null;
  /** A live auction an admin paused: the clock is not running. */
  pausedAt?: string | null;
  /** The bid panel's format: "1d 4h", "5h 12m", "42m", "4:37" (DECISIONS.md point 45). */
  panel?: boolean;
}

export function Countdown({ endsAt, startsAt, status, initialNow, className, voided, pausedAt, panel = false }: CountdownProps) {
  const target = status === "upcoming" ? startsAt ?? null : endsAt;
  const { remaining, isFinalMinutes, isUnderHour, isOver } = useCountdown(target, initialNow);

  if (status === "sold") return <span className={className}>Sold</span>;
  if (status === "reserve_not_met") return <span className={className}>Reserve not met</span>;
  if (status === "ended") return <span className={className}>Ended</span>;
  if (status === "withdrawn") return <span className={className}>{voided ? "Result void" : "Withdrawn"}</span>;
  if (status === "live" && pausedAt) return <span className={className}>Paused</span>;
  if (status === "rejected" || status === "draft") return <span className={className}>Not scheduled</span>;

  // The end time has passed: bidding is over, whatever the database says for the next few seconds (it closes the
  // auction once a minute). Never "Closing…"; the result follows when the server has settled it.
  if (status === "live" && isOver) {
    return <span className={className}>Bidding closed</span>;
  }

  return (
    <time
      dateTime={target ?? undefined}
      className={cn("tabular", status === "live" && (isFinalMinutes || isUnderHour) && "text-signal", className)}
    >
      {status === "upcoming" && <span className="mr-1 text-mute">Opens in</span>}
      {panel ? formatPanelTime(remaining) : formatCountdown(remaining)}
    </time>
  );
}
