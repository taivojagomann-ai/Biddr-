import type { MetadataRoute } from "next";
import { isProduction } from "@/lib/env";

/**
 * robots.txt (DECISIONS.md point 33). The live site is open to crawlers except for the private and transactional
 * pages: the admin, the API, a member's account (messages, purchases, payments), the contact form, sign-in steps,
 * identity returns, and the sell form. Every other environment (staging, local) disallows everything.
 */
export default function robots(): MetadataRoute.Robots {
  if (!isProduction()) return { rules: { userAgent: "*", disallow: "/" } };
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/admin", "/api/", "/account", "/auctions/*/contact", "/sell", "/two-factor", "/identity", "/auth/"],
    },
  };
}
