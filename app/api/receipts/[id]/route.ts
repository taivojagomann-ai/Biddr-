import { requireAdmin } from "@/lib/admin";
import { receiptFileName, type ReceiptRow } from "@/lib/receipts/issue";
import { renderReceiptPdf } from "@/lib/invoice/pdf";
import { getServerSupabase } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A receipt or refund receipt: the winner gets their own (RLS: "buyers read their
 * receipts"), an admin with two-step verification any; everyone else 404. Rendered from
 * the receipt's stored (unchangeable) data on every download, like invoices, so receipts
 * issued before a layout change open in the current layout too (e.g. without Stripe ids).
 * The copy stored in the private bucket at issue time stays as the archived original and
 * is what the email attached.
 */
export async function GET(_req: Request, props: { params: Promise<{ id: string }> }): Promise<Response> {
  const params = await props.params;
  if (!UUID_RE.test(params.id)) return new Response("Not found", { status: 404 });
  const supabase = getServerSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return new Response("Sign in to download your receipt.", { status: 401 });

  let { data: receipt } = await supabase.from("receipts").select("*").eq("id", params.id).maybeSingle<ReceiptRow>();
  if (!receipt) {
    const admin = await requireAdmin();
    if (admin) ({ data: receipt } = await admin.db.from("receipts").select("*").eq("id", params.id).maybeSingle<ReceiptRow>());
  }
  if (!receipt) return new Response("Not found", { status: 404 });

  const pdf = await renderReceiptPdf(receipt, { testMode: !process.env.STRIPE_SECRET_KEY?.startsWith("sk_live_") });
  return new Response(Buffer.from(pdf), {
    headers: {
      "content-type": "application/pdf",
      // Shown in the browser's PDF viewer (a new tab); its Save button uses this file name.
      "content-disposition": `inline; filename="${receiptFileName(receipt)}"`,
      "cache-control": "private, no-store",
    },
  });
}
