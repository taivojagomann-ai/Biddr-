import { cn } from "@/lib/utils";

export type RingTone = "orange" | "red" | "green" | "grey";

const STROKE: Record<RingTone, string> = { orange: "#FF5500", red: "#EF4444", green: "#22C55E", grey: "#52525B" };

/**
 * The circular countdown of the last minute and the result ring (DECISIONS.md point 45). Purely visual: the numbers and words
 * in it are for the eye, and a visually hidden live status says the same for screen readers (the caller adds aria-hidden).
 * `progress` is the share still left: 1 is a full ring, 0 an empty one. The ring drains clockwise from the top.
 * Track #27272A, round caps; the arc eases over one second (not at all with prefers-reduced-motion).
 */
export function FinalRing({
  size, stroke, progress, tone, children, className,
}: {
  size: number;
  stroke: number;
  progress: number;
  tone: RingTone;
  children?: React.ReactNode;
  className?: string;
}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const p = Math.min(1, Math.max(0, progress));
  return (
    <div data-ring-tone={tone} className={cn("relative shrink-0", className)} style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden="true" focusable="false">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#27272A" strokeWidth={stroke} />
        {p > 0 ? (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={STROKE[tone]}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${c} ${c}`}
            // A negative offset keeps the arc's end at the top and pulls its start clockwise: it drains clockwise.
            strokeDashoffset={-(1 - p) * c}
            className="motion-safe:transition-[stroke-dashoffset] motion-safe:duration-1000 motion-safe:ease-linear"
          />
        ) : null}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">{children}</div>
    </div>
  );
}
