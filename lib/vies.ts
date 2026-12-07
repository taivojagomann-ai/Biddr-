import "server-only";
import { COUNTRY_NAMES, isEuCountry } from "./countries";

/**
 * EU VAT number check through the European Commission's VIES service (free, no key).
 * Server-side only. VIES_API_URL overrides the base URL (the tests point it at a mock).
 */
export type ViesStatus = "valid" | "invalid" | "unavailable";

export interface ViesResult {
  status: ViesStatus;
  /** The name VIES returns for a valid number (some countries return none). */
  name: string | null;
  /** Normalised number without spaces, starting with the country prefix, e.g. "EE123456789". */
  number: string;
}

/** Shown when VIES says the number does not exist. */
export const VIES_INVALID_COPY = "The EU VAT number check (VIES) did not find this number. Check the country and the digits, or leave the field empty.";
/** Shown when VIES could not be reached; the number is kept and can be checked again. */
export const VIES_UNAVAILABLE_COPY = "The EU VAT number check (VIES) is not available right now. Your number was saved; save again later to check it.";

const BASE = "https://ec.europa.eu/taxation_customs/vies/rest-api";

/** VIES calls Greece "EL"; Biddr uses ISO "GR". */
export const viesPrefix = (country: string) => (country === "GR" ? "EL" : country);

/** "ee 123-456 789" with country EE → "EE123456789"; strips a leading country prefix if present. */
export function normaliseVat(country: string, raw: string): string {
  const prefix = viesPrefix(country);
  let v = raw.toUpperCase().replace(/[\s.\-_/]/g, "");
  if (v.startsWith(prefix)) v = v.slice(prefix.length);
  return `${prefix}${v}`;
}

/** A VAT number's country prefix as an ISO country (EL → GR). */
export function vatCountry(number: string | null | undefined): string | null {
  const p = (number ?? "").slice(0, 2).toUpperCase();
  const c = p === "EL" ? "GR" : p;
  return isEuCountry(c) ? c : null;
}

export async function checkVat(country: string, raw: string): Promise<ViesResult> {
  const number = normaliseVat(country, raw);
  const body = number.slice(2);
  if (!isEuCountry(country) || !/^[A-Z0-9]{2,14}$/.test(body)) return { status: "invalid", name: null, number };
  const base = (process.env.VIES_API_URL || BASE).replace(/\/$/, "");
  try {
    const res = await fetch(`${base}/ms/${viesPrefix(country)}/vat/${encodeURIComponent(body)}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    if (!res.ok) return { status: res.status === 400 || res.status === 404 ? "invalid" : "unavailable", name: null, number };
    const j = (await res.json()) as { isValid?: boolean; valid?: boolean; name?: string; userError?: string };
    if (j.userError && j.userError !== "VALID" && j.userError !== "INVALID") return { status: "unavailable", name: null, number };
    const valid = j.isValid ?? j.valid ?? false;
    const name = typeof j.name === "string" && j.name.trim() && j.name.trim() !== "---" ? j.name.trim() : null;
    return { status: valid ? "valid" : "invalid", name: valid ? name : null, number };
  } catch {
    return { status: "unavailable", name: null, number };
  }
}

export const countryName = (c: string) => (isEuCountry(c) ? COUNTRY_NAMES[c] : c);
