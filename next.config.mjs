import { PHASE_PRODUCTION_BUILD } from "next/constants.js";
import { checkEnvironment } from "./lib/env-check.mjs";

/** @type {import('next').NextConfig} */
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL) : null;
const supabaseHost = supabaseUrl ? supabaseUrl.hostname : "localhost";
// "http" only for a local Supabase (supabase start, or the a11y test's mock).
const supabaseProtocol = supabaseUrl?.protocol === "http:" ? "http" : "https";

const nextConfig = {
  // Next.js 15.2+ streams the page's metadata after the content for normal browsers, which leaves <link rel="manifest"> in the
  // body (browsers ignore it there). A pattern that matches every user agent keeps the metadata in <head> for everyone.
  htmlLimitedBots: /.*/,
  // The end-to-end build uses its own folder so it never overwrites the normal one.
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  experimental: {
    // The demo data loader (run from /admin) reads the real cover photos from disk,
    // so they must be shipped with that page's server code on Vercel.
    // The invoice PDF embeds its fonts, read from disk at runtime.
    outputFileTracingIncludes: {
      "/admin/demo-data": ["./lib/demo/photos/**/*"],
      "/api/invoices/[id]": ["./lib/invoice/fonts/**/*"],
      "/api/receipts/[id]": ["./lib/invoice/fonts/**/*"],
      // The winner's "premium paid" email attaches the invoice PDF.
      "/api/email/send": ["./lib/invoice/fonts/**/*"],
      // The support assistant reads Biddr's content (legal drafts, FAQ, How it works, rules).
      // The legal pages render the texts in content/legal.
      "/terms": ["./content/legal/**/*"],
      "/terms/bidding": ["./content/legal/**/*"],
      "/privacy": ["./content/legal/**/*"],
      "/api/chat": ["./content/**/*", "./DECISIONS.md"],
    },
  },
  images: {
    remotePatterns: [{ protocol: supabaseProtocol, hostname: supabaseHost, pathname: "/storage/v1/object/public/**" }],
  },
};

// A build whose environment label and Stripe keys disagree is refused, so a test site can't get live keys
// (and the live site can't get test keys) by mistake. See docs/ENVIRONMENTS.md.
export default (phase) => {
  if (phase === PHASE_PRODUCTION_BUILD) {
    const problems = checkEnvironment(process.env);
    if (problems.length) {
      throw new Error(`Environment check failed:\n- ${problems.join("\n- ")}\nSee docs/ENVIRONMENTS.md.`);
    }
  }
  return nextConfig;
};
