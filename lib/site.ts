// Site-wide copy and links. Placeholders in [brackets] must be filled in before launch.

/** The site's positioning line: home intro, default meta description, link previews. */
export const SITE_INTRO = "Rare finds. Brought back to life. Ready for a new story.";

/** Contact addresses (the Terms, section 21, and the Privacy Policy). */
export const SUPPORT_EMAIL = "support@biddr.org";
export const GENERAL_EMAIL = "hello@biddr.org";
export const PRIVACY_EMAIL = "privacy@biddr.org";

/** TODO before launch: legal entity details shown in the footer. */
export const COMPANY_DETAILS = "[Company name, registry code, address]";

/**
 * Footer links, in the same order on every page (WCAG 3.2.6 Consistent help).
 * "How it works" is in the menu only; "About" is here only (DECISIONS.md point 8).
 */
export const FOOTER_LINKS = [
  { label: "About", href: "/about" },
  { label: "Help and contact", href: `mailto:${SUPPORT_EMAIL}` },
  { label: "Terms", href: "/terms" },
  { label: "Bidding terms", href: "/terms/bidding" },
  { label: "Privacy", href: "/privacy" },
  { label: "Cookie Policy", href: "/cookies" },
] as const;

/**
 * Absolute site origin for shares and Open Graph tags. Set NEXT_PUBLIC_SITE_URL in
 * Vercel (e.g. https://biddr.org). Previews fall back to VERCEL_URL, local dev to localhost.
 */
export function siteUrl(): string {
  const explicit = process.env.NEXT_PUBLIC_SITE_URL;
  if (explicit) return explicit.replace(/\/+$/, "");
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return "http://localhost:3000";
}
