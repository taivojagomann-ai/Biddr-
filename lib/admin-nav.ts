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

export type SectionKey = "dashboard" | "auctions" | "people" | "money" | "support" | "settings";

/** A main section (the left sidebar); its sub-pages are the tabs at the top of the page. The dashboard has none. */
export type Section = { key: SectionKey; label: string; tabs: NavItem[] };

export const ADMIN_SECTIONS: Section[] = [
  { key: "dashboard", label: "Dashboard", tabs: [] },
  {
    key: "auctions",
    label: "Auctions",
    tabs: [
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
    key: "people",
    label: "People",
    tabs: [
      { key: "users", label: "Users", href: "/admin/users" },
      { key: "business", label: "Business profiles", href: "/admin/users#business", badge: "business" },
    ],
  },
  {
    key: "money",
    label: "Money",
    tabs: [
      { key: "payments", label: "Payments", href: "/admin/payments" },
      { key: "invoices", label: "Invoices", href: "/admin/invoices" },
      { key: "finance", label: "Finance", href: "/admin/finance" },
      { key: "cancellations", label: "Cancellations", href: "/admin/cancellations", badge: "cancellations" },
    ],
  },
  {
    key: "support",
    label: "Support",
    tabs: [
      { key: "support", label: "Support chats", href: "/admin/messages?tab=support", badge: "support" },
      { key: "conversations", label: "Reported conversations", href: "/admin/messages" },
      { key: "reports", label: "Reports", href: "/admin/reports" },
    ],
  },
  {
    key: "settings",
    label: "Settings",
    tabs: [
      { key: "legal", label: "Legal texts", href: "/admin/legal" },
      { key: "usage", label: "Usage and costs", href: "/admin/usage" },
      { key: "demo", label: "Demo data", href: "/admin/demo-data" },
      { key: "activity", label: "Activity log", href: "/admin/activity" },
    ],
  },
];

/** Where a section's sidebar link goes: its first tab (the dashboard has none). Fixed, so the address never depends on the counts. */
export function sectionHref(section: Section): string {
  return section.tabs[0]?.href ?? "/admin";
}

/** A section's badge: the action counts of its tabs added up. */
export function sectionBadge(section: Section, counts: Record<CountKey, { count: number }>): number {
  return section.tabs.reduce((sum, t) => sum + (t.badge ? counts[t.badge].count : 0), 0);
}

/** The section and tab of the current page. A tab is null on a page that belongs to a section but is no tab (one auction, one report). */
export function activeNav(
  pathname: string,
  params: URLSearchParams,
  hash: string,
): { section: Section; tab: string | null; detail: boolean } | null {
  const dashboard = ADMIN_SECTIONS[0]!;
  const key = activeNavKey(pathname, params, hash);
  const p = pathname.replace(/\/+$/, "") || "/";
  if (key === "dashboard") return { section: dashboard, tab: null, detail: false };
  if (key) {
    const section = ADMIN_SECTIONS.find((s) => s.tabs.some((t) => t.key === key));
    if (!section) return null;
    // A page below a tab's own address (one report, one support chat) keeps the tab marked but has its own h1.
    const tabPath = section.tabs.find((t) => t.key === key)!.href.split(/[?#]/)[0];
    return { section, tab: key, detail: p !== tabPath };
  }
  if (p.startsWith("/admin/auctions/")) return { section: ADMIN_SECTIONS.find((s) => s.key === "auctions")!, tab: null, detail: true };
  return null;
}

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
