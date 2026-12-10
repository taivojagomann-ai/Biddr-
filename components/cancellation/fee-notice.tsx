import { LocalDateTime } from "@/components/local-date-time";
import { formatEur } from "@/lib/format";
import { COMPANY } from "@/lib/company";
import { getAdminSupabase } from "@/lib/supabase/server";

type Row = { id: string; auction_id: string; fee_eur: number; invoice_id: string | null; due_at: string | null; overdue_at: string | null };

/**
 * The seller's open cancellation fee invoices (Terms and Conditions section 5.6): what is due, by
 * when, the invoice, and what an overdue fee blocks. Renders nothing when there is none.
 */
export async function FeeNotice({ userId, className }: { userId: string; className?: string }) {
  const { data } = await getAdminSupabase()
    .from("cancellation_cases")
    .select("id, auction_id, fee_eur, invoice_id, due_at, overdue_at")
    .eq("seller_id", userId)
    .eq("status", "invoiced")
    .order("due_at", { ascending: true })
    .returns<Row[]>();
  const rows = data ?? [];
  if (rows.length === 0) return null;
  const now = Date.now();
  return (
    <section aria-labelledby="fee-notice" data-fee-notice="" className={className ?? "mt-6 rounded-lg border border-signal/50 bg-signal/10 p-4 text-sm"}>
      <h2 id="fee-notice" className="font-bold">
        You have an unpaid cancellation fee
      </h2>
      <ul className="mt-2 space-y-2">
        {rows.map((r) => {
          const late = r.due_at !== null && Date.parse(r.due_at) < now;
          return (
            <li key={r.id}>
              <strong>{formatEur(r.fee_eur)}</strong>
              {r.due_at ? (
                <>
                  {late ? ", overdue since " : ", pay by "}
                  <LocalDateTime iso={r.due_at} />
                </>
              ) : null}
              {r.invoice_id ? (
                <>
                  {" · "}
                  <a href={`/api/invoices/${r.invoice_id}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">
                    Open the invoice
                  </a>
                </>
              ) : null}
            </li>
          );
        })}
      </ul>
      <p className="mt-2">
        The fee applies under section 5.6 of the Terms and Conditions. Pay by bank transfer within 14 days of the invoice date, quoting the invoice number. Until it is paid, you can&apos;t create or schedule listings,
        place bids or buy paid features. Your account, messages and ongoing sales stay open. Questions? Write to {COMPANY.email}.
      </p>
    </section>
  );
}
