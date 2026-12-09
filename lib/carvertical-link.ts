/**
 * The "Check this car's history on carVertical" link on the auction page (DECISIONS.md point 11), built
 * the way carVertical's integration guide for classifieds describes:
 * https://www.carvertical.com/precheck?vin=<VIN>, with the partner parameters
 * a=<A>&b=<B> before vin when Biddr has an affiliate account. No dependencies, so
 * it can be tested on its own.
 */
export const CARVERTICAL_HOME = "https://www.carvertical.com";
export const CARVERTICAL_PRECHECK = `${CARVERTICAL_HOME}/precheck`;

export interface CarVerticalAffiliate {
  a: string;
  b: string | null;
}

/** Biddr's affiliate parameters from the environment (server only); null when CARVERTICAL_AFFILIATE_A isn't set. */
export function getCarVerticalAffiliate(env: Record<string, string | undefined> = process.env): CarVerticalAffiliate | null {
  const a = env.CARVERTICAL_AFFILIATE_A?.trim();
  if (!a) return null;
  return { a, b: env.CARVERTICAL_AFFILIATE_B?.trim() || null };
}

/** A VIN in carVertical's form: uppercase, no spaces; null unless it has exactly 17 valid characters (no I, O or Q). */
export function cleanVin(vin: string | null | undefined): string | null {
  const v = (vin ?? "").replace(/\s+/g, "").toUpperCase();
  return /^[A-HJ-NPR-Z0-9]{17}$/.test(v) ? v : null;
}

/** The link with the VIN filled in; carVertical's home page when the VIN isn't a valid 17-character one. */
export function carVerticalCheckUrl(vin: string | null | undefined, affiliate: CarVerticalAffiliate | null = null): string {
  const v = cleanVin(vin);
  if (!v) return CARVERTICAL_HOME;
  const params: string[] = [];
  if (affiliate?.a) params.push(`a=${encodeURIComponent(affiliate.a)}`);
  if (affiliate?.a && affiliate.b) params.push(`b=${encodeURIComponent(affiliate.b)}`);
  params.push(`vin=${encodeURIComponent(v)}`);
  return `${CARVERTICAL_PRECHECK}?${params.join("&")}`;
}
