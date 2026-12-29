import type { Metadata } from "next";
import { AdminPageHeading } from "@/components/admin/page-heading";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LocalDateTime } from "@/components/local-date-time";
import { requireAdmin } from "@/lib/admin";
import { recentActivity } from "@/lib/admin-activity";

export const metadata: Metadata = { title: "Activity log" };
export const dynamic = "force-dynamic";

/** What admins did and what the system did, newest first. */
export default async function AdminActivityPage() {
  const ctx = await requireAdmin();
  if (!ctx) notFound();
  const rows = await recentActivity(ctx.db, 100);
  return (
    <main className="container max-w-5xl py-8 sm:py-8 sm:py-10">
      <AdminPageHeading title="Activity log">Admin actions and key events (auctions ending, buyer&apos;s premiums paid). The latest 100.</AdminPageHeading>
      {rows.length === 0 ? (
        <p className="mt-8 text-sm text-mute">Nothing has happened yet.</p>
      ) : (
        <div className="mt-6 overflow-x-auto">
          <table className="w-full min-w-[40rem] text-left text-sm">
            <caption className="sr-only">Recent activity, newest first</caption>
            <thead className="text-mute">
              <tr>
                <th scope="col" className="py-2 pr-4 font-semibold">When</th>
                <th scope="col" className="py-2 pr-4 font-semibold">What</th>
                <th scope="col" className="py-2 font-semibold">By</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id} className="border-t border-line align-top">
                  <td className="py-2 pr-4 whitespace-nowrap text-mute">
                    <LocalDateTime iso={a.at} />
                  </td>
                  <td className="py-2 pr-4">
                    {a.href ? (
                      <Link href={a.href} className="underline underline-offset-4 hover:text-signal">
                        {a.what}
                      </Link>
                    ) : (
                      a.what
                    )}
                  </td>
                  <td className="py-2">{a.by}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
