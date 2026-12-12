import { z } from "zod";
import { EU_CODES } from "./countries";

/**
 * Business sellers (DECISIONS.md point 20). Pure module (no server imports) shared by the profile
 * form, its server action, the sell form and the admin panel.
 */
export type BusinessStatus = "not_checked" | "checked" | "needs_changes" | "suspended" | "terminated";

export const BUSINESS_STATUS_LABEL: Record<BusinessStatus, string> = {
  not_checked: "Waiting for Biddr's check",
  checked: "Checked by Biddr",
  needs_changes: "Needs changes",
  suspended: "Suspended",
  terminated: "Account ended",
};

/** Buyers on Biddr are always private persons (DECISIONS.md point 20). */
export const PRIVATE_BUYER_NOTE = "You bid and buy as a private person.";
/** About the car price in the bidding terms and the FAQ (no VAT choice on listings, DECISIONS.md point 20). */
export const BUSINESS_PRICE_NOTE = "Prices from business sellers include VAT where it applies.";

export const BUSINESS_BUCKET = "business-uploads";

export const EU_LAW_LABEL = "I confirm that the business only offers products and services that comply with EU law.";
export const CONSUMER_NOTICE =
  "When you sell to a private buyer through Biddr, consumer law applies to you as the seller, which may include a 14-day right of withdrawal for distance sales. You're responsible for meeting these obligations.";
export const CONSUMER_NOTICE_LABEL = "I understand";

/** Admin checklist items (stored in business_profiles.checklist). */
export const BUSINESS_CHECKLIST = [
  { key: "exists", label: "Company exists and is active" },
  { key: "authorised", label: "Verified person is a board member or has a valid authorisation" },
] as const;

export interface BusinessProfile {
  user_id: string;
  company_name: string;
  registry_code: string;
  country: string;
  address: string;
  email: string;
  phone: string;
  vat_number: string | null;
  vat_status: "valid" | "invalid" | "unavailable" | null;
  vat_name: string | null;
  vat_checked_at: string | null;
  eu_law_confirmed_at: string;
  consumer_notice_confirmed_at: string;
  status: BusinessStatus;
  status_reason: string | null;
  checked_at: string | null;
  checklist: Record<string, boolean>;
  authorisation_path: string | null;
  submitted_at: string;
  /** Set when Biddr has given 30 days' notice to end the account (status stays "checked" until then). */
  terminates_at: string | null;
}

export const BUSINESS_COLUMNS =
  "user_id, company_name, registry_code, country, address, email, phone, vat_number, vat_status, vat_name, vat_checked_at, eu_law_confirmed_at, consumer_notice_confirmed_at, status, status_reason, checked_at, checklist, authorisation_path, submitted_at, terminates_at";

export type BusinessField =
  | "company_name" | "registry_code" | "country" | "address" | "email" | "phone"
  | "vat_number" | "eu_law" | "consumer_notice" | "authorisation";

export type BusinessFormState = {
  error?: string;
  notice?: string;
  fieldErrors?: Partial<Record<BusinessField, string>>;
};

const checkbox = (msg: string) =>
  z.union([z.literal("on"), z.literal("")]).refine((v) => v === "on", msg);

export const businessSchema = z.object({
  company_name: z.string().trim().min(1, "Enter the company name.").max(120, "Keep the name under 120 characters."),
  registry_code: z.string().trim().min(1, "Enter the registry code.").max(40, "Keep the code under 40 characters."),
  country: z.enum(EU_CODES, { errorMap: () => ({ message: "Choose the country the company is registered in." }) }),
  address: z.string().trim().min(5, "Enter the business address.").max(300, "Keep the address under 300 characters."),
  email: z.string().trim().toLowerCase().email("Enter a valid business email.").max(200),
  phone: z
    .string()
    .transform((v) => v.replace(/[\s\-()]/g, ""))
    .pipe(z.string().regex(/^\+[1-9]\d{6,14}$/, "Enter the number with its country code, like +372 5123 4567.")),
  vat_number: z.string().trim().max(24, "That VAT number is too long.").optional().default(""),
  eu_law: checkbox("Confirm that the business complies with EU law."),
  /** Required the first time only (the action enforces it); kept in the profile afterwards. */
  consumer_notice: z.string().optional().default(""),
  authorisation_path: z.string().max(300).optional().default(""),
});

/** The fields whose change sends a checked profile back to "Not checked". */
export const CORE_FIELDS = ["company_name", "registry_code", "country", "address"] as const;

/** Where the admin looks the company up. Estonia: the e-Business Register. */
export function registerLink(country: string, code: string): { label: string; href: string } {
  const q = encodeURIComponent(code);
  if (country === "EE") return { label: "e-Business Register (Estonia)", href: `https://ariregister.rik.ee/eng/company/${q}` };
  return {
    label: "EU Business Registers Interconnection System (BRIS)",
    href: `https://e-justice.europa.eu/489/EN/business_registers_search_by_name_in_the_eu`,
  };
}
