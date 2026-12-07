"use server";
import { revalidatePath } from "next/cache";
import { businessSchema, CORE_FIELDS, type BusinessField, type BusinessFormState } from "@/lib/business";
import { getBusinessProfile } from "@/lib/business-profile";
import { isEuCountry } from "@/lib/countries";
import { getAdminSupabase, getServerSupabase } from "@/lib/supabase/server";
import { checkVat, VIES_INVALID_COPY, VIES_UNAVAILABLE_COPY, vatCountry } from "@/lib/vies";

function text(formData: FormData, key: string): string {
  const v = formData.get(key);
  return typeof v === "string" ? v : "";
}

/**
 * "I sell as a business": saves the member's business profile (once, not per listing). The member is
 * checked first, then everything is written with the service role to the member's own row.
 * A new profile, or a checked one whose company details changed, goes back to "Not checked" and the
 * admins are told. The VAT number, if any, is checked in VIES on every save.
 */
export async function saveBusinessProfile(_prev: BusinessFormState, formData: FormData): Promise<BusinessFormState> {
  const supabase = getServerSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Your session has expired. Sign in again to save your business profile." };

  const db = getAdminSupabase();
  const existing = await getBusinessProfile(user.id, db);
  const needsNotice = !existing?.consumer_notice_confirmed_at;

  const parsed = businessSchema.safeParse({
    company_name: text(formData, "company_name"),
    registry_code: text(formData, "registry_code"),
    country: text(formData, "business_country"),
    address: text(formData, "address"),
    email: text(formData, "business_email"),
    phone: text(formData, "business_phone"),
    vat_number: text(formData, "vat_number"),
    eu_law: text(formData, "eu_law"),
    consumer_notice: text(formData, "consumer_notice"),
    authorisation_path: text(formData, "authorisation_path"),
  });
  if (!parsed.success) {
    const fieldErrors: Partial<Record<BusinessField, string>> = {};
    for (const issue of parsed.error.issues) {
      const k = issue.path[0];
      const key = k === "country" ? "country" : k === "authorisation_path" ? "authorisation" : (k as BusinessField);
      fieldErrors[key] ??= issue.message;
    }
    if (needsNotice && text(formData, "consumer_notice") !== "on") fieldErrors.consumer_notice = "Confirm that you understand.";
    return { fieldErrors };
  }
  const d = parsed.data;
  if (needsNotice && d.consumer_notice !== "on") return { fieldErrors: { consumer_notice: "Confirm that you understand." } };

  // The authorisation file must sit in the member's own folder of the private bucket.
  const authPath = d.authorisation_path;
  if (authPath && !new RegExp(`^${user.id}/authorisation-[0-9a-f-]{36}\\.(pdf|jpg|jpeg|png|webp)$`).test(authPath)) {
    return { fieldErrors: { authorisation: "That file didn't upload properly. Add it again." } };
  }

  // VAT number: the country is the company's unless the number starts with another EU prefix.
  const rawVat = d.vat_number.replace(/[\s.\-_/]/g, "");
  let vat: { number: string | null; status: "valid" | "invalid" | "unavailable" | null; name: string | null; checkedAt: string | null } =
    { number: null, status: null, name: null, checkedAt: null };
  if (rawVat.length > 18) return { fieldErrors: { vat_number: "That VAT number is too long." } };
  if (rawVat) {
    const prefixed = vatCountry(rawVat);
    const country = prefixed && isEuCountry(prefixed) ? prefixed : d.country;
    const r = await checkVat(country, rawVat);
    vat = { number: r.number, status: r.status, name: r.name, checkedAt: new Date().toISOString() };
  }

  const now = new Date().toISOString();
  const coreChanged = !existing || CORE_FIELDS.some((f) => existing[f] !== d[f]);
  const resubmit = !existing || existing.status === "needs_changes" || (existing.status === "checked" && coreChanged);
  const row = {
    user_id: user.id,
    company_name: d.company_name,
    registry_code: d.registry_code,
    country: d.country,
    address: d.address,
    email: d.email,
    phone: d.phone,
    vat_number: vat.number,
    vat_status: vat.status,
    vat_name: vat.name,
    vat_checked_at: vat.checkedAt,
    eu_law_confirmed_at: existing?.eu_law_confirmed_at ?? now,
    consumer_notice_confirmed_at: existing?.consumer_notice_confirmed_at ?? now,
    authorisation_path: authPath || existing?.authorisation_path || null,
    updated_at: now,
    ...(resubmit
      ? { status: "not_checked", status_reason: null, checked_at: null, checked_by: null, checklist: {}, submitted_at: now }
      : {}),
  };
  // The authorisation can be removed by sending "remove".
  if (text(formData, "authorisation_remove") === "1" && !authPath) row.authorisation_path = null;

  const { error } = await db.from("business_profiles").upsert(row, { onConflict: "user_id" });
  if (error) return { error: "We couldn't save your business profile. Check your connection and try again." };

  if (resubmit) {
    const { data: admins } = await db.from("profiles").select("id").eq("role", "admin").returns<{ id: string }[]>();
    const others = (admins ?? []).filter((a) => a.id !== user.id);
    if (others.length) {
      await db.from("notifications").insert(others.map((a) => ({ user_id: a.id, type: "business_submitted", data: { user_id: user.id, company_name: d.company_name } })));
    }
  }

  revalidatePath("/account/setup");
  revalidatePath("/sell");
  if (vat.status === "invalid") return { notice: "Business profile saved.", fieldErrors: { vat_number: VIES_INVALID_COPY } };
  if (vat.status === "unavailable") return { notice: `Business profile saved. ${VIES_UNAVAILABLE_COPY}` };
  return { notice: resubmit ? "Business profile saved. Biddr will check it before your business listings can be scheduled." : "Business profile saved." };
}
