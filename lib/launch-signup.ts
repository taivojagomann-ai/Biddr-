/** The launch list on the pre-launch Coming soon page (DECISIONS.md point 44). Shared by the form and the route. */
export const MAX_SIGNUPS_PER_HOUR = 5;
export const EMAIL_MAX_LENGTH = 254;

/** A simple shape check (one @, a dot in the domain, no spaces or angle brackets). The address is only used to tell the owner. */
const EMAIL_SHAPE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;

/** The address, trimmed and in lower case, or null when it is not a usable address. */
export function normalizeEmail(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const email = input.trim().toLowerCase();
  return email.length <= EMAIL_MAX_LENGTH && EMAIL_SHAPE.test(email) ? email : null;
}
