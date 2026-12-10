/** @type {import('next').NextConfig} */
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL) : null;
const supabaseHost = supabaseUrl ? supabaseUrl.hostname : "localhost";
// "http" only for a local Supabase (supabase start, or the a11y test's mock).
const supabaseProtocol = supabaseUrl?.protocol === "http:" ? "http" : "https";

const nextConfig = {
  // The end-to-end build uses its own folder so it never overwrites the normal one.
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  experimental: {
    // The demo data loader (run from /admin) reads the real cover photos from disk,
    // so they must be shipped with that page's server code on Vercel.
    // The invoice PDF embeds its fonts, read from disk at runtime.
    outputFileTracingIncludes: {
      "/admin": ["./lib/demo/photos/**/*"],
      "/api/invoices/[id]": ["./lib/invoice/fonts/**/*"],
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

export default nextConfig;
