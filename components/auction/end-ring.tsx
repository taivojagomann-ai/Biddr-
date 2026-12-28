import { Check, Gavel } from "lucide-react";
import { FinalRing, type RingTone } from "./final-ring";
import { formatMmSs, type EndView } from "@/lib/auction-end";
import { cn } from "@/lib/utils";

const RED_TEXT = "text-[#F87171]";
const GREEN = "text-[#22C55E]";

function tone(view: EndView): RingTone {
  if (view.kind === "ring") return view.red ? "red" : "orange";
  if (view.kind === "won") return "green";
  return "grey";
}

function progress(view: EndView): number {
  if (view.kind === "ring") return view.progress;
  if (view.kind === "closed") return 0;
  return 1; // won and settled results: a full ring in its own colour
}

/**
 * The ring of a not-"running" end state (DECISIONS.md point 45): the countdown of the last minute (orange, red for the last 10 s),
 * "Bidding closed" (grey, empty), "You won!" (green) or the result (grey). `size="lg"` is the 128 px ring of the desktop panel,
 * `size="sm"` the 56 px one (52 px for the other states) of the phone bar. The countdown numbers are aria-hidden (a visually hidden live status says "1 minute left", "10 seconds left", "Bidding closed"); the words of "Bidding closed", "You won!" and the result stay readable.
 */
export function EndRing({ view, size }: { view: Exclude<EndView, { kind: "running" }>; size: "lg" | "sm" }) {
  const lg = size === "lg";
  const pulse = view.kind === "ring" && view.red ? "motion-safe:animate-pulse" : "";
  return (
    <FinalRing size={lg ? 128 : view.kind === "ring" ? 56 : 52} stroke={lg ? 8 : 5} progress={progress(view)} tone={tone(view)} className={cn("pointer-events-none")}>
      <span aria-hidden={view.kind === "ring" ? true : undefined} className="flex flex-col items-center justify-center">
        {view.kind === "ring" ? (
          lg ? (
            <span className={cn("font-wide text-3xl font-black tabular", view.red ? RED_TEXT : "text-chalk", pulse)}>{formatMmSs(view.remaining)}</span>
          ) : (
            <span className={cn("font-wide text-[13px] font-black leading-none tabular", view.red ? RED_TEXT : "text-chalk", pulse)}>{formatMmSs(view.remaining)}</span>
          )
        ) : view.kind === "won" ? (
          lg ? <span className={cn("font-wide text-lg font-black leading-tight", GREEN)}>You won!</span> : <Check className={cn("size-6", GREEN)} strokeWidth={3} />
        ) : view.kind === "closed" ? (
          lg ? <span className="px-3 font-wide text-base font-extrabold leading-tight">Bidding closed</span> : <Gavel className="size-5 text-mute" />
        ) : lg ? (
          <span className="px-3 font-wide text-lg font-extrabold leading-tight">{view.label}</span>
        ) : (
          <Gavel className="size-5 text-mute" />
        )}
      </span>
    </FinalRing>
  );
}
