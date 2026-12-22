/**
 * The admin sidebar (DECISIONS.md point 32). One list, used by the shell and by the tests.
 * `badge` names an action count (lib/admin-counts.ts): only items that need the admin to act have one.
 */
export type CountKey = "review" | "checks" | "listingReports" | "business" | "support" | "cancellations";

export type NavItem = {
  key: string;
  label: string;
  href: string;
  /** Which action count this item shows as a badge; none for information-only items. */
  badge?: CountKey;
};
export type NavGroup = { label: string | null; items: NavItem[] };

export const ADMIN_NAV: NavGroup[] = [
  { label: null, items: [{ key: "dashboard", label: "Dashboard", href: "/admin" }] },
  {
    label: "Auctions",
    items: [
      { key: "review", label: "To review", href: "/admin/auctions?tab=review", badge: "review" },
      { key: "checks", label: "Needs a check", href: "/admin/auctions?tab=checks", badge: "checks" },
      { key: "scheduled", label: "Scheduled", href: "/admin/auctions?tab=scheduled" },
      { key: "live", label: "Live", href: "/admin/auctions?tab=live" },
      { key: "finished", label: "Finished", href: "/admin/auctions?tab=finished" },
      { key: "closed", label: "Rejected or withdrawn", href: "/admin/auctions?tab=closed" },
      { key: "listing-reports", label: "Listing reports", href: "/admin/listing-reports", badge: "listingReports" },
      { key: "premium-seats", label: "Premium seats", href: "/admin/premium-seats" },
    ],
  },
  {
    label: "People",
    items: [
      { key: "users", label: "Users", href: "/admin/users" },
      { key: "business", label: "Business profiles", href: "/admin/users#business", badge: "business" },
    ],
  },
  {
    label: "Money",
    items: [
      { key: "payments", label: "Payments", href: "/admin/payments" },
      { key: "invoices", label: "Invoices", href: "/admin/invoices" },
      { key: "finance", label: "Finance", href: "/admin/finance" },
      { key: "cancellations", label: "Cancellations", href: "/admin/cancellations", badge: "cancellations" },
    ],
  },
  {
    label: "Support",
    items: [
      { key: "support", label: "Support chats", href: "/admin/messages?tab=support", badge: "support" },
      { key: "conversations", label: "Reported conversations", href: "/admin/messages" },
      { key: "reports", label: "Reports", href: "/admin/reports" },
    ],
  },
  {
    label: "Settings",
    items: [
      { key: "legal", label: "Legal texts", href: "/admin/legal" },
      { key: "usage", label: "Usage and costs", href: "/admin/usage" },
      { key: "demo", label: "Demo data", href: "/admin/demo-data" },
      { key: "activity", label: "Activity log", href: "/admin/activity" },
    ],
  },
];

/** The key of the item that is the current page, or null (for example on a single auction's page). */
export function activeNavKey(pathname: string, params: URLSearchParams, hash: string): string | null {
  const p = pathname.replace(/\/+$/, "") || "/";
  if (p === "/admin") return "dashboard";
  if (p === "/admin/auctions") {
    const tab = params.get("tab");
    return ["review", "checks", "scheduled", "live", "finished", "closed"].includes(tab ?? "") ? tab : "review";
  }
  if (p === "/admin/users") return hash.startsWith("#business") ? "business" : "users";
  if (p === "/admin/messages" || p.startsWith("/admin/messages/")) {
    return params.get("tab") === "support" || p.startsWith("/admin/messages/support") ? "support" : "conversations";
  }
  const simple: [string, string][] = [
    ["/admin/listing-reports", "listing-reports"],
    ["/admin/premium-seats", "premium-seats"],
    ["/admin/payments", "payments"],
    ["/admin/invoices", "invoices"],
    ["/admin/finance", "finance"],
    ["/admin/cancellations", "cancellations"],
    ["/admin/reports", "reports"],
    ["/admin/legal", "legal"],
    ["/admin/usage", "usage"],
    ["/admin/demo-data", "demo"],
    ["/admin/activity", "activity"],
  ];
  for (const [prefix, key] of simple) if (p === prefix || p.startsWith(`${prefix}/`)) return key;
  return null;
}
