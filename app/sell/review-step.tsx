import { Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { COUNTRY_NAMES, formatEur, formatKm } from "@/lib/format";
import { BODY_STYLES, REGISTRATION_LABELS, labelOf } from "@/lib/listing-details";
import { STEP, euCountryName, photoSectionsFor, type SellErrors, type SellPhotos, type StepId } from "@/lib/sell";
import { cn } from "@/lib/utils";
import { FieldError, StepHeading, fieldId } from "./field";
import type { SellValues } from "./types";

function isEmpty(v: React.ReactNode): boolean {
  if (v === null || v === undefined || v === false || v === "") return true;
  // <Bullets> with nothing to show
  if (typeof v === "object" && "props" in v && Array.isArray((v.props as { items?: unknown }).items)) {
    return !(v.props as { items: string[] }).items.some((s) => s.trim());
  }
  return false;
}

function num(v: string): number | null {
  const n = Number(v.replace(/[\s.,]/g, ""));
  return v.trim() && Number.isFinite(n) ? n : null;
}

/** Non-empty items as a bulleted list, or nothing (Row then shows "Not given"). */
function Bullets({ items }: { items: string[] }) {
  const list = items.map((s) => s.trim()).filter(Boolean);
  if (!list.length) return null;
  return (
    <ul className="list-disc space-y-0.5 pl-4">
      {list.map((s, i) => (
        <li key={i}>{s}</li>
      ))}
    </ul>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[8.5rem_1fr] gap-3 py-2 text-sm sm:grid-cols-[11rem_1fr]">
      <dt className="text-mute">{label}</dt>
      <dd className="min-w-0 break-words">{isEmpty(value) ? <span className="text-mute">Not given</span> : value}</dd>
    </div>
  );
}

function Block({
  title,
  step,
  onEdit,
  hasErrors,
  children,
}: {
  title: string;
  step: StepId;
  onEdit: (step: StepId) => void;
  hasErrors: boolean;
  children: React.ReactNode;
}) {
  return (
    <section className={cn("rounded-lg border bg-panel p-4", hasErrors ? "border-signal" : "border-line")}>
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-semibold">{title}</h3>
        <Button type="button" variant="ghost" size="sm" onClick={() => onEdit(step)} aria-label={`Edit ${title.toLowerCase()}`}>
          Edit
        </Button>
      </div>
      {hasErrors ? <p className="mt-1 text-xs text-signal">Something here needs fixing. Select Edit to see what.</p> : null}
      <dl className="mt-2 divide-y divide-line">{children}</dl>
    </section>
  );
}

export function ReviewStep({
  values,
  photos,
  errors,
  stepsWithErrors,
  onEdit,
  onConfirm,
  onAcceptTerms,
  onPreview,
}: {
  values: SellValues;
  photos: SellPhotos;
  errors: SellErrors;
  stepsWithErrors: ReadonlySet<StepId>;
  onEdit: (step: StepId) => void;
  onConfirm: (v: boolean) => void;
  onAcceptTerms: (v: boolean) => void;
  /** Opens the full-page preview of the listing. */
  onPreview: () => void;
}) {
  const restored = values.hadDamage === "yes";
  const make = values.make;
  const year = num(values.year);
  const mileage = num(values.mileageKm);
  const start = num(values.startingBid);
  const reserve = num(values.reserve);
  const reportKm = num(values.reportMileage);
  const cover = photos.exterior[0];
  const confirmId = fieldId("confirmed");
  const termsId = fieldId("termsAccepted");

  return (
    <section>
      <StepHeading title="Review" intro="Check everything once more. You can't edit the listing after you submit it." />
      <div className="mt-6 flex flex-col gap-3 rounded-lg border border-field bg-panel p-4 sm:flex-row sm:items-center sm:justify-between">
        <p id="sell-preview-intro" className="text-sm text-mute">
          See the auction page exactly as buyers will. Nothing is saved or published.
        </p>
        <Button id="sell-preview-button" type="button" variant="outline" onClick={onPreview} aria-describedby="sell-preview-intro" className="shrink-0">
          <Eye aria-hidden />
          Preview listing
        </Button>
      </div>

      <div className="overflow-hidden rounded-lg border border-line bg-panel">
        <div className="aspect-[16/9] bg-asphalt">
          {cover ? (
            // eslint-disable-next-line @next/next/no-img-element -- user upload preview
            <img src={cover} alt="Cover photo" className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full items-center justify-center text-sm text-mute">No cover photo yet</div>
          )}
        </div>
        <div className="p-4">
          <p className="text-xs uppercase tracking-wider text-mute">Cover photo</p>
          <p className="font-wide text-lg font-bold">
            {[year, make, values.model, values.variant].filter(Boolean).join(" ") || "Your car"}
          </p>
        </div>
      </div>

      <div className="mt-6 space-y-4">
        <Block title="Car" step={STEP.car} onEdit={onEdit} hasErrors={stepsWithErrors.has(STEP.car)}>
          <Row label="Make and model" value={[make, values.model, values.variant].filter(Boolean).join(" ")} />
          <Row label="Year" value={values.year} />
          <Row label="VIN" value={<span className="font-mono">{values.vin}</span>} />
          <Row label="Mileage" value={mileage !== null ? formatKm(mileage) : ""} />
          <Row label="Engine" value={values.engine} />
          <Row label="Transmission" value={values.transmission} />
          <Row label="Drivetrain" value={values.drivetrain} />
          <Row label="Exterior colour" value={values.exteriorColor} />
          <Row label="Interior" value={values.interiorColor} />
          <Row label="Body style" value={labelOf(BODY_STYLES, values.bodyStyle || null)} />
          <Row label="Owners" value={values.ownerCount} />
          <Row
            label="Seller"
            value={
              values.sellerType === "dealer"
                ? [`Business: ${values.dealerName}`, values.dealerRegistryCode ? `registry code ${values.dealerRegistryCode}` : ""].filter(Boolean).join(", ")
                : "Private person"
            }
          />
          <Row
            label="Registration"
            value={[
              labelOf(REGISTRATION_LABELS, values.registrationCountry || null),
              values.isRegistered === "yes" ? "registered" : values.isRegistered === "no" ? "not registered right now" : "",
            ]
              .filter(Boolean)
              .join(", ")}
          />
          <Row
            label="Location"
            value={[values.city, values.country ? COUNTRY_NAMES[values.country] : ""].filter(Boolean).join(", ")}
          />
        </Block>

        <Block title="History" step={STEP.history} onEdit={onEdit} hasErrors={stepsWithErrors.has(STEP.history)}>
          <Row
            label="Accident damage"
            value={values.hadDamage === "yes" ? "Yes, repaired" : values.hadDamage === "no" ? "No" : ""}
          />
          {restored ? (
            <Row label="Damage and repair" value={<span className="whitespace-pre-line">{values.damageSummary}</span>} />
          ) : null}
        </Block>

        <Block title="Details" step={STEP.details} onEdit={onEdit} hasErrors={stepsWithErrors.has(STEP.details)}>
          <Row label="Highlights" value={<Bullets items={values.highlights} />} />
          <Row label="Equipment" value={<Bullets items={values.equipment} />} />
          <Row
            label="Modifications"
            value={values.noModifications ? "None, factory specification" : <Bullets items={values.modifications} />}
          />
          <Row
            label="Known flaws"
            value={values.noKnownFlaws ? "Seller is not aware of any flaws" : <Bullets items={values.knownFlaws} />}
          />
          <Row
            label="Service history"
            value={
              <Bullets
                items={values.serviceHistory
                  .filter((r) => r.date || r.description)
                  .map((r) => [r.date, r.mileage ? `${r.mileage} km` : "", r.description, r.workshop].filter(Boolean).join(", "))}
              />
            }
          />
          <Row label="Items included" value={<Bullets items={values.itemsIncluded} />} />
          <Row label="Seller notes" value={values.sellerNotes ? <span className="whitespace-pre-line">{values.sellerNotes}</span> : ""} />
        </Block>

        <Block title="Photos" step={STEP.photos} onEdit={onEdit} hasErrors={stepsWithErrors.has(STEP.photos)}>
          {photoSectionsFor(restored).map((s) => (
            <Row key={s.key} label={s.label} value={`${photos[s.key].length} photos`} />
          ))}
          <Row label="Video" value={values.videoUrl} />
          <Row label="Repair video" value={values.repairVideoUrl} />
        </Block>

        <Block title="Price and inspection" step={STEP.price} onEdit={onEdit} hasErrors={stepsWithErrors.has(STEP.price)}>
          <Row label="Starting bid" value={start !== null ? formatEur(start) : ""} />
          <Row label="Reserve price" value={reserve !== null ? `${formatEur(reserve)} (private)` : "No reserve"} />
          <Row
            label="Dealer inspection"
            value={
              values.dealerInspection === "yes"
                ? "Yes, report uploaded"
                : values.dealerInspection === "no"
                  ? "No, list without an inspection"
                  : ""
            }
          />
          {values.dealerInspection === "yes" ? (
            <>
              <Row
                label="Dealer"
                value={[values.reportDealerName, values.reportDealerCity, euCountryName(values.reportDealerCountry)]
                  .filter(Boolean)
                  .join(", ")}
              />
              <Row label="Inspection date" value={values.reportDate} />
              <Row label="Mileage on the report" value={reportKm !== null ? formatKm(reportKm) : ""} />
              <Row
                label="Report files"
                value={values.reportFiles.length ? `${values.reportFiles.length} ${values.reportFiles.length === 1 ? "file" : "files"}` : ""}
              />
            </>
          ) : null}
          <Row
            label="Vehicle history report"
            value={values.historyReport === "yes" ? "Yes, carVertical report added" : "No"}
          />
          {values.historyReport === "yes" ? (
            <>
              <Row
                label="History report files"
                value={values.historyFiles.length ? `${values.historyFiles.length} ${values.historyFiles.length === 1 ? "file" : "files"}` : ""}
              />
              <Row label="carVertical link" value={values.historyLink} />
              <Row
                label="Share with buyers"
                value={values.historyShareAllowed ? "Yes, buyers can open the report" : "No, buyers see Biddr's summary only"}
              />
            </>
          ) : null}
        </Block>
      </div>

      <div className="mt-6">
        <label
          className={cn(
            "flex cursor-pointer items-start gap-3 rounded-lg border bg-panel p-4 text-sm",
            errors.confirmed ? "border-signal" : "border-line",
          )}
        >
          <input
            id={confirmId}
            type="checkbox"
            checked={values.confirmed}
            onChange={(e) => onConfirm(e.target.checked)}
            aria-invalid={errors.confirmed ? true : undefined}
            aria-describedby={errors.confirmed ? `${confirmId}-error` : undefined}
            className="mt-0.5 size-4 shrink-0 accent-[#FF5500]"
          />
          <span>I confirm the information is accurate and I have the right to sell this car.</span>
        </label>
        <div className="mt-1.5">
          <FieldError id={`${confirmId}-error`} error={errors.confirmed} />
        </div>
        <label
          className={cn(
            "mt-3 flex cursor-pointer items-start gap-3 rounded-lg border bg-panel p-4 text-sm",
            errors.termsAccepted ? "border-signal" : "border-line",
          )}
        >
          <input
            id={termsId}
            type="checkbox"
            checked={values.termsAccepted}
            onChange={(e) => onAcceptTerms(e.target.checked)}
            aria-invalid={errors.termsAccepted ? true : undefined}
            aria-describedby={errors.termsAccepted ? `${termsId}-error` : undefined}
            className="mt-0.5 size-4 shrink-0 accent-[#FF5500]"
          />
          <span>
            I have read and accept the{" "}
            <a href="/terms" target="_blank" rel="noreferrer" className="underline underline-offset-4 hover:text-signal">
              Terms and Conditions
            </a>
            , including the seller warranties (section 5.2) and the seller cancellation fee (section 5.6).
          </span>
        </label>
        <div className="mt-1.5">
          <FieldError id={`${termsId}-error`} error={errors.termsAccepted} />
        </div>
        <p className="mt-4 text-sm text-mute">
          <span className="font-semibold text-chalk">After you submit:</span>{" "}
          {values.dealerInspection === "yes"
            ? "We'll review your listing and check the dealer's inspection report."
            : "We'll review your listing."}
        </p>
      </div>
    </section>
  );
}
