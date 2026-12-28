import { isProduction } from "@/lib/env";

/**
 * Shown at the top of every page on any environment that is not production, and on any site running Stripe test
 * keys (pk_test_…), so nobody mistakes a test site for the live one (DECISIONS.md point 33). Dark text on the brand
 * orange is about 6:1 (WCAG 1.4.3). It is part of the page flow, not fixed, so it never covers the phone bid bar
 * or the Help button.
 */
export function TestModeBanner() {
  const stripeTest = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.startsWith("pk_test_");
  if (isProduction() && !stripeTest) return null;
  return (
    <div className="bg-signal px-safe py-1.5 text-center text-xs font-semibold text-asphalt sm:text-sm">
      <p>Test environment – payments are not real</p>
    </div>
  );
}
