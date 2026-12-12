import Image from "next/image";
import { REPORT_PURGED_NOTE } from "@/lib/report-purge-shared";
import { ExternalLink } from "lucide-react";
import { carVerticalCheckUrl, type CarVerticalAffiliate } from "@/lib/carvertical-link";
import { HISTORY_TEXT, OLD_CAR_YEAR } from "@/lib/history-report";
import type { Auction } from "@/lib/types";

/**
 * carVertical's logo, exactly as provided (white on transparent, 2000 × 280 px):
 * only scaled proportionally, never recoloured, cropped or redrawn. 21 px high
 * (at least 16 px), 150 px wide (the same 50:7 ratio), with clear space of at least
 * half its height (11 px) on every side, on our dark background. Used only in this
 * section, never as a sign that carVertical endorses or partners with Biddr
 * (DECISIONS.md point 11).
 */
export const CARVERTICAL_LOGO = { src: "/partners/carvertical-logo.png", width: 150, height: 21, clearSpace: 11 } as const;

function CarVerticalLogo() {
  return (
    <span className="inline-flex shrink-0" style={{ padding: CARVERTICAL_LOGO.clearSpace }} data-testid="carvertical-logo">
      <Image
        src={CARVERTICAL_LOGO.src}
        alt="carVertical"
        width={CARVERTICAL_LOGO.width}
        height={CARVERTICAL_LOGO.height}
        style={{ width: CARVERTICAL_LOGO.width, height: CARVERTICAL_LOGO.height }}
      />
    </span>
  );
}

const linkClass = "inline-flex min-h-11 items-center gap-1.5 font-semibold underline underline-offset-4 hover:text-signal";

/**
 * "Vehicle history report" (DECISIONS.md point 11). With an accepted carVertical
 * report: Biddr's summary and, only if the seller allowed sharing, a link to the
 * report. Without one: a plain notice and a link that opens carVertical with the
 * car's VIN filled in (carVertical's home page if the VIN isn't a valid 17-character
 * one). With affiliate parameters (server environment) the link carries them and a
 * short commission line is shown under it.
 */
export function HistoryReportSection({
  auction,
  affiliate = null,
}: {
  auction: Pick<Auction, "vin" | "year" | "history_report_verified" | "history_summary" | "history_report_public_link" | "history_report_purged_at">;
  affiliate?: CarVerticalAffiliate | null;
}) {
  const verified = auction.history_report_verified;
  return (
    <section aria-labelledby="vehicle-history-heading" className="rounded-lg border border-line bg-panel p-4 sm:p-5">
      {/* The logo's clear space is its own padding; the negative top margin only overlaps the section's empty padding. */}
      <div className={verified ? "-mt-[11px] flex flex-wrap items-center justify-between gap-x-4" : undefined}>
        <h2 id="vehicle-history-heading" className="text-lg font-bold">
          {HISTORY_TEXT.heading}
        </h2>
        {verified ? <CarVerticalLogo /> : null}
      </div>
      {verified ? (
        <>
          <p className="mt-2 text-sm">{HISTORY_TEXT.provided}</p>
          {auction.history_summary.length ? (
            <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">
              {auction.history_summary.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          ) : null}
          {auction.history_report_public_link ? (
            <p className="mt-3 text-sm">
              <a href={auction.history_report_public_link} target="_blank" rel="noopener noreferrer" className={linkClass}>
                {HISTORY_TEXT.viewFull}
                <ExternalLink aria-hidden className="size-4" />
                <span className="sr-only"> (carVertical, opens in a new tab)</span>
              </a>
            </p>
          ) : null}
        </>
      ) : (
        <>
          <p className="mt-2 text-sm">{HISTORY_TEXT.none}</p>
          <div className="mt-3 text-sm">
            <span className="inline-flex flex-wrap items-center">
              <a href={carVerticalCheckUrl(auction.vin, affiliate)} target="_blank" rel="noopener noreferrer" className={linkClass}>
                {HISTORY_TEXT.checkLink}
                <ExternalLink aria-hidden className="size-4" />
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
              <CarVerticalLogo />
            </span>
            {affiliate ? <p className="text-xs text-mute">{HISTORY_TEXT.affiliateNote}</p> : null}
          </div>
        </>
      )}
      {auction.history_report_purged_at ? (
        <p data-report-purged="history" className="mt-3 text-sm text-mute">{REPORT_PURGED_NOTE}</p>
      ) : null}
      {auction.year < OLD_CAR_YEAR ? <p className="mt-3 text-sm text-mute">{HISTORY_TEXT.oldCar}</p> : null}
    </section>
  );
}
