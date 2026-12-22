import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AdminShell } from "@/components/admin/admin-shell";
import { getAdminAccess, requireAdmin } from "@/lib/admin";
import { getAdminCounts } from "@/lib/admin-counts";

export const metadata: Metadata = { title: "Admin", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/**
 * Admins only, after two-step verification. Everyone else gets a plain 404, so
 * the panel's existence isn't revealed. (The middleware sends an admin without
 * the second step to /two-factor with the page they wanted; this is the backstop.)
 * Every admin page sits in the same frame: top bar, navigation on the left, the page on the right.
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const access = await getAdminAccess();
  if (access.status === "needs_2fa") redirect("/two-factor?next=%2Fadmin");
  if (access.status !== "ok") notFound();
  const ctx = await requireAdmin();
  if (!ctx) notFound();
  const [counts, { data: me }] = await Promise.all([
    getAdminCounts(ctx.db),
    ctx.db.from("profiles").select("username, full_name").eq("id", ctx.adminId).maybeSingle<{ username: string | null; full_name: string | null }>(),
  ]);
  const { withdrawals: _withdrawals, ...badgeCounts } = counts;
  void _withdrawals;
  return (
    <AdminShell adminName={me?.username ?? me?.full_name ?? "Admin"} initialCounts={badgeCounts}>
      {children}
    </AdminShell>
  );
}
