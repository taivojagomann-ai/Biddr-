"use client";
import { useEffect, useId, useRef, useState } from "react";
import { useFormState, useFormStatus } from "react-dom";
import { CircleCheck, CircleDot, FileText, Loader2, TriangleAlert, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { LocalDateTime } from "@/components/local-date-time";
import {
  BUSINESS_STATUS_LABEL, CONSUMER_NOTICE, CONSUMER_NOTICE_LABEL, EU_LAW_LABEL,
  type BusinessField, type BusinessFormState, type BusinessStatus,
} from "@/lib/business";
import { ACCEPT_PHOTOS_AND_PDF, FORMATS_TEXT, isPdfFile, isPhotoFile } from "@/lib/file-types";
import { PhotoError, resizePhoto } from "@/lib/photo-upload";
import { PROFILE_COUNTRIES } from "@/lib/profile";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { saveBusinessProfile } from "./business-actions";

export interface BusinessDefaults {
  company_name: string;
  registry_code: string;
  country: string;
  address: string;
  email: string;
  phone: string;
  vat_number: string;
  vat_status: "valid" | "invalid" | "unavailable" | null;
  vat_name: string | null;
  vat_checked_at: string | null;
  euLawConfirmed: boolean;
  consumerConfirmedAt: string | null;
  authorisationName: string | null;
}

const initial: BusinessFormState = {};

function Submit({ exists }: { exists: boolean }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="lg" className="w-full" disabled={pending}>
      {pending ? "Saving…" : exists ? "Save business profile" : "Save and submit for a check"}
    </Button>
  );
}

function StatusLine({ status, reason }: { status: BusinessStatus; reason: string | null }) {
  const Icon = status === "checked" ? CircleCheck : status === "needs_changes" ? TriangleAlert : CircleDot;
  return (
    <div data-business-status={status} className="rounded-md border border-line bg-asphalt/40 p-3 text-sm">
      <p className="flex items-center gap-2 font-semibold">
        <Icon aria-hidden className="size-4 shrink-0" />
        <span>
          <span className="sr-only">Business profile status: </span>
          {BUSINESS_STATUS_LABEL[status]}
        </span>
      </p>
      {status === "needs_changes" && reason ? <p className="mt-1">Reason: {reason}</p> : null}
      {status === "not_checked" ? <p className="mt-1 text-mute">Biddr checks your business before your business listings can be scheduled.</p> : null}
      {status === "checked" ? <p className="mt-1 text-mute">Buyers see &quot;Business seller&quot; on your listings.</p> : null}
    </div>
  );
}

function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: string; error?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-semibold">
        {label}
      </label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="text-xs text-signal">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-xs text-mute">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** One private authorisation file (PDF or photo), uploaded straight to the member's own folder. */
function AuthorisationUpload({ userId, initialName, error }: { userId: string; initialName: string | null; error?: string }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [path, setPath] = useState("");
  const [name, setName] = useState<string | null>(initialName);
  const [removed, setRemoved] = useState(false);

  async function add(file: File | undefined) {
    if (!file) return;
    setErr(null);
    setBusy(true);
    try {
      let blob: Blob = file;
      let ext = "pdf";
      let contentType = "application/pdf";
      if (isPdfFile(file)) {
        if (file.size > 10 * 1024 * 1024) throw new PhotoError(`${file.name} is larger than 10 MB.`);
      } else if (isPhotoFile(file)) {
        const p = await resizePhoto(file);
        blob = p.blob;
        ext = p.ext;
        contentType = p.contentType;
      } else {
        throw new PhotoError(`${file.name} isn't a PDF or a photo. Add a ${FORMATS_TEXT} file.`);
      }
      const p = `${userId}/authorisation-${crypto.randomUUID()}.${ext}`;
      const { error: upErr } = await getBrowserSupabase().storage.from("business-uploads").upload(p, blob, { contentType });
      if (upErr) throw new PhotoError(`${file.name} didn't upload. Try again.`);
      setPath(p);
      setName(file.name);
      setRemoved(false);
    } catch (e) {
      setErr(e instanceof PhotoError ? e.message : `${file.name} couldn't be added. Try again.`);
    }
    setBusy(false);
    if (input.current) input.current.value = "";
  }

  return (
    <div>
      <p id={`${id}-label`} className="text-sm font-semibold">
        Authorisation (optional)
      </p>
      <p id={`${id}-hint`} className="mt-1 text-xs text-mute">
        If you are not a board member, add the company&apos;s signed authorisation for you to sell on its behalf. Private: only you and Biddr&apos;s team can open it.
      </p>
      <input type="hidden" name="authorisation_path" value={path} />
      <input type="hidden" name="authorisation_remove" value={removed ? "1" : ""} />
      {name && !removed ? (
        <p className="mt-2 flex min-h-11 items-center gap-2 rounded-md border border-line bg-asphalt/40 px-3 text-sm">
          <FileText aria-hidden className="size-4 shrink-0 text-mute" />
          <span className="min-w-0 flex-1 truncate">{name}</span>
          <Button type="button" variant="ghost" className="min-h-11" onClick={() => { setRemoved(true); setPath(""); }}>
            Remove<span className="sr-only"> {name}</span>
          </Button>
        </p>
      ) : null}
      <input
        ref={input}
        id={`${id}-input`}
        type="file"
        accept={ACCEPT_PHOTOS_AND_PDF}
        className="sr-only"
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-hint`}
        disabled={busy}
        onChange={(e) => void add(e.target.files?.[0])}
      />
      <Button type="button" variant="outline" className="mt-2 min-h-11" disabled={busy} onClick={() => input.current?.click()}>
        {busy ? <Loader2 aria-hidden className="animate-spin" /> : <Upload aria-hidden />}
        {name && !removed ? "Replace file" : "Add a file"}
        <span className="sr-only">: authorisation</span>
      </Button>
      {err || error ? (
        <p role="alert" className="mt-2 text-sm text-signal">
          {err ?? error}
        </p>
      ) : null}
    </div>
  );
}

const ORDER: [BusinessField, string][] = [
  ["company_name", "company_name"], ["registry_code", "registry_code"], ["country", "business_country"], ["address", "address"],
  ["email", "business_email"], ["phone", "business_phone"], ["vat_number", "vat_number"], ["eu_law", "eu_law"], ["consumer_notice", "consumer_notice"],
];

export function BusinessForm({
  userId, exists, status, reason, defaults,
}: { userId: string; exists: boolean; status: BusinessStatus; reason: string | null; defaults: BusinessDefaults }) {
  const [state, formAction] = useFormState(saveBusinessProfile, initial);
  const fe = state.fieldErrors ?? {};

  useEffect(() => {
    const first = ORDER.find(([f]) => fe[f]);
    if (first) document.getElementById(first[1])?.focus();
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  const d = (id: string, f: BusinessField) => (fe[f] ? `${id}-error` : `${id}-hint`);

  return (
    <form action={formAction} className="mt-4 space-y-5" noValidate>
      {exists ? <StatusLine status={status} reason={reason} /> : null}

      <Field id="company_name" label="Company name" error={fe.company_name} hint="Shown on your listings once Biddr has checked the business.">
        <Input id="company_name" name="company_name" defaultValue={defaults.company_name} maxLength={120} autoComplete="organization" required aria-invalid={Boolean(fe.company_name)} aria-describedby={d("company_name", "company_name")} />
      </Field>
      <Field id="registry_code" label="Registry code" error={fe.registry_code} hint="Your company's number in its business register.">
        <Input id="registry_code" name="registry_code" defaultValue={defaults.registry_code} maxLength={40} autoCapitalize="none" spellCheck={false} required aria-invalid={Boolean(fe.registry_code)} aria-describedby={d("registry_code", "registry_code")} />
      </Field>
      <Field id="business_country" label="Country of registration" error={fe.country}>
        <NativeSelect id="business_country" name="business_country" defaultValue={defaults.country} required aria-invalid={Boolean(fe.country)} aria-describedby={fe.country ? "business_country-error" : undefined}>
          <option value="" disabled>
            Choose a country
          </option>
          {PROFILE_COUNTRIES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field id="address" label="Business address" error={fe.address} hint="Private. Street, postcode, city.">
        <Textarea id="address" name="address" defaultValue={defaults.address} rows={3} maxLength={300} autoComplete="street-address" required aria-invalid={Boolean(fe.address)} aria-describedby={d("address", "address")} className="min-h-20" />
      </Field>
      <Field id="business_email" label="Business email" error={fe.email} hint="Private. Used for questions about your business and sale documents.">
        <Input id="business_email" name="business_email" type="email" defaultValue={defaults.email} maxLength={200} autoComplete="email" required aria-invalid={Boolean(fe.email)} aria-describedby={d("business_email", "email")} />
      </Field>
      <Field id="business_phone" label="Business phone" error={fe.phone} hint="Private. With the country code, like +372 5123 4567.">
        <Input id="business_phone" name="business_phone" type="tel" inputMode="tel" defaultValue={defaults.phone} maxLength={32} autoComplete="tel" required aria-invalid={Boolean(fe.phone)} aria-describedby={d("business_phone", "phone")} />
      </Field>
      <Field id="vat_number" label="VAT number (optional)" error={fe.vat_number} hint="With the country prefix, like EE123456789. Biddr checks it in the EU's VIES service when you save.">
        <Input id="vat_number" name="vat_number" defaultValue={defaults.vat_number} maxLength={24} autoCapitalize="characters" spellCheck={false} aria-invalid={Boolean(fe.vat_number)} aria-describedby={d("vat_number", "vat_number")} />
      </Field>
      {defaults.vat_number && defaults.vat_status ? (
        <p data-vat-status={defaults.vat_status} className="-mt-2 text-xs text-mute">
          {defaults.vat_status === "valid"
            ? <>VAT number valid in VIES{defaults.vat_name ? <> (registered as {defaults.vat_name})</> : null}, checked {defaults.vat_checked_at ? <LocalDateTime iso={defaults.vat_checked_at} dateOnly /> : null}.</>
            : defaults.vat_status === "invalid"
              ? "VAT number not found in VIES."
              : "VAT number not checked yet: VIES was not available."}
        </p>
      ) : null}

      <AuthorisationUpload userId={userId} initialName={defaults.authorisationName} error={fe.authorisation} />

      <div className="space-y-1.5">
        <div className="flex items-start gap-3">
          <input id="eu_law" name="eu_law" type="checkbox" defaultChecked={defaults.euLawConfirmed} required aria-invalid={Boolean(fe.eu_law)} aria-describedby={fe.eu_law ? "eu_law-error" : undefined} className="mt-1 size-5 shrink-0 accent-signal" />
          <label htmlFor="eu_law" className="text-sm">
            {EU_LAW_LABEL}
          </label>
        </div>
        {fe.eu_law ? <p id="eu_law-error" className="text-xs text-signal">{fe.eu_law}</p> : null}
      </div>

      <section aria-labelledby="consumer-notice-heading" className="space-y-2 rounded-md border border-line p-3">
        <h3 id="consumer-notice-heading" className="text-sm font-semibold">
          Consumer rights
        </h3>
        <p id="consumer-notice-text" className="text-sm">
          {CONSUMER_NOTICE}
        </p>
        {defaults.consumerConfirmedAt ? (
          <p className="text-xs text-mute">
            You confirmed this on <LocalDateTime iso={defaults.consumerConfirmedAt} dateOnly />.
          </p>
        ) : (
          <>
            <div className="flex items-start gap-3">
              <input id="consumer_notice" name="consumer_notice" type="checkbox" required aria-invalid={Boolean(fe.consumer_notice)} aria-describedby={fe.consumer_notice ? "consumer_notice-error consumer-notice-text" : "consumer-notice-text"} className="mt-1 size-5 shrink-0 accent-signal" />
              <label htmlFor="consumer_notice" className="text-sm">
                {CONSUMER_NOTICE_LABEL}
              </label>
            </div>
            {fe.consumer_notice ? <p id="consumer_notice-error" className="text-xs text-signal">{fe.consumer_notice}</p> : null}
          </>
        )}
      </section>

      {state.error ? (
        <p role="alert" className="rounded-md border border-signal/40 bg-signal/10 px-3 py-2 text-sm text-chalk">
          {state.error}
        </p>
      ) : null}
      {state.notice ? (
        <p role="status" className="rounded-md border border-line bg-asphalt/60 px-3 py-2 text-sm">
          {state.notice}
        </p>
      ) : null}

      <Submit exists={exists} />
    </form>
  );
}
