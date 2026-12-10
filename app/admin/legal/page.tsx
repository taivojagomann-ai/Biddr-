import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LocalDateTime } from "@/components/local-date-time";
import { requireAdmin } from "@/lib/admin";
import { LegalPublishForm } from "./legal-publish-form";

export const metadata: Metadata = { title: "Legal documents" };
export const dynamic = "force-dynamic";

const LABEL: Record<string, string> = { terms: "Terms and Conditions", bidding: "Bidding Terms", privacy: "Privacy Policy" };

export default async function AdminLegalPage() {
  const ctx = await requireAdmin();
  if (!ctx) notFound();
  const { data } = await ctx.db
    .from("legal_documents")
    .select("id, doc, published_at, effective_at, notice_sent_at")
    .order("published_at", { ascending: false })
    .limit(50)
    .returns<{ id: string; doc: string; published_at: string; effective_at: string; notice_sent_at: string | null }[]>();
  const rows = data ?? [];
  return (
    <main className="container max-w-3xl py-8 sm:py-12">
      <Link href="/admin" className="text-sm text-mute hover:text-chalk">← All auctions</Link>
      <h1 className="mt-4 font-wide text-3xl font-extrabold tracking-tight">Legal documents</h1>
      <p className="mt-1 text-sm text-mute">
        Record when a new text of the Terms, Bidding Terms or Privacy Policy is published. Members who haven&apos;t accepted the new Terms or
        Privacy Policy are asked to when it applies. A change that applies later needs 15 days&apos; notice (Terms, section 18).
      </p>
      <LegalPublishForm />
      <h2 className="mt-10 font-wide text-xl font-extrabold">History</h2>
      {rows.length === 0 ? (
        <p className="mt-2 text-sm text-mute">Nothing recorded yet.</p>
      ) : (
        <ul className="mt-3 divide-y divide-line rounded-lg border border-line text-sm">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap justify-between gap-2 p-3">
              <span className="font-semibold">{LABEL[r.doc] ?? r.doc}</span>
              <span className="text-mute">
                Published <LocalDateTime iso={r.published_at} />, applies from <LocalDateTime iso={r.effective_at} />
                {r.notice_sent_at ? ", notice sent" : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
