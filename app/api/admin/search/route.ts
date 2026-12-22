import { NextResponse, type NextRequest } from "next/server";
import { requireAdmin } from "@/lib/admin";
import { INVOICE_TZ } from "@/lib/invoice/list";

export const dynamic = "force-dynamic";

export type SearchResult = { kind: "user" | "auction" | "invoice"; id: string; title: string; detail: string; href: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Characters that mean something in a LIKE pattern or in a PostgREST filter list (an underscore only matches any one character, which is harmless). */
const cleanTerm = (q: string) => q.replace(/[%\\,()*]/g, " ").replace(/\s+/g, " ").trim();

/**
 * The admin top bar's search: members by username, name or email, auctions by title or id, invoices by number.
 * Admins only (404 for everyone else), at most five hits per kind.
 */
export async function GET(req: NextRequest) {
  const ctx = await requireAdmin();
  if (!ctx) return new NextResponse("Not found", { status: 404 });
  const raw = (req.nextUrl.searchParams.get("q") ?? "").slice(0, 80);
  const q = cleanTerm(raw);
  if (q.length < 2) return NextResponse.json({ results: [] satisfies SearchResult[] });

  const auctionQuery = ctx.db.from("auctions").select("id, title, status").limit(5);
  const [users, auctions, invoices] = await Promise.all([
    ctx.db.rpc("admin_search_users", { p_query: q, p_limit: 5 }),
    UUID.test(q) ? auctionQuery.eq("id", q.toLowerCase()) : auctionQuery.ilike("title", `%${q}%`).order("created_at", { ascending: false }),
    ctx.db.from("invoices").select("id, number, kind, issued_at, details").ilike("number", `%${q}%`).order("issued_at", { ascending: false }).limit(5),
  ]);

  const day = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: INVOICE_TZ }).format(new Date(iso));
  const results: SearchResult[] = [
    ...((users.data ?? []) as { id: string; username: string | null; full_name: string | null; email: string | null }[]).map((u) => ({
      kind: "user" as const,
      id: u.id,
      title: u.username ?? u.full_name ?? "Member",
      detail: [u.full_name && u.full_name !== u.username ? u.full_name : null, u.email].filter(Boolean).join(" · "),
      href: "/admin/users",
    })),
    ...((auctions.data ?? []) as { id: string; title: string; status: string }[]).map((a) => ({
      kind: "auction" as const,
      id: a.id,
      title: a.title,
      detail: a.status.replace(/_/g, " "),
      href: `/admin/auctions/${a.id}`,
    })),
    ...((invoices.data ?? []) as { id: string; number: string; kind: string; issued_at: string; details: { buyer?: { name?: string } } }[]).map((i) => ({
      kind: "invoice" as const,
      id: i.id,
      title: i.number,
      detail: `${i.kind === "credit_note" ? "Credit note" : "Invoice"} · ${i.details?.buyer?.name ?? ""}`.replace(/ · $/, ""),
      href: `/admin/invoices?from=${day(i.issued_at)}&to=${day(i.issued_at)}`,
    })),
  ];
  return NextResponse.json({ results }, { headers: { "Cache-Control": "no-store" } });
}
