"use server";
import { revalidatePath } from "next/cache";
import { getServerSupabase } from "@/lib/supabase/server";
import { emailConfigured, sendEmail } from "@/lib/email/send";
import { renderEmail } from "@/lib/email/layout";

/** The member accepts the Terms and Conditions and Privacy Policy that apply now (re-acceptance after a change). */
export async function acceptCurrentLegal(): Promise<{ ok: boolean }> {
  const supabase = getServerSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false };
  const { error } = await supabase.rpc("accept_legal", { p_docs: ["terms", "privacy"], p_context: "reaccept" });
  if (error) return { ok: false };
  revalidatePath("/", "layout");
  return { ok: true };
}

/**
 * Bidding Terms section 7: the bidder confirms that Biddr may start its service now and that the
 * right of withdrawal ends when the auction ends. Recorded once per auction, then confirmed by email.
 */
export async function acknowledgeWithdrawal(auctionId: string): Promise<{ ok: boolean }> {
  const supabase = getServerSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false };
  const { data: already } = await supabase
    .from("legal_acceptances")
    .select("accepted_at")
    .eq("user_id", user.id)
    .eq("auction_id", auctionId)
    .eq("context", "bidding_withdrawal")
    .maybeSingle();
  const { error } = await supabase.rpc("acknowledge_withdrawal", { p_auction: auctionId });
  if (error) return { ok: false };
  if (!already && user.email && emailConfigured()) {
    try {
      const { data: auction } = await supabase.from("auctions").select("title").eq("id", auctionId).maybeSingle<{ title: string }>();
      const mail = renderEmail({
        subject: "Your confirmation: bidding starts now",
        preview: "You confirmed that your right of withdrawal ends when the auction ends.",
        heading: "Your confirmation",
        paragraphs: [
          `You confirmed that Biddr may start its service now for ${auction?.title ?? "this auction"} and that your right of withdrawal ends when the auction ends (Bidding Terms, section 7).`,
          "Keep this email for your records.",
        ],
      });
      await sendEmail({ to: user.email, ...mail });
    } catch {
      // The confirmation email is a courtesy; the acknowledgement itself is recorded.
    }
  }
  return { ok: true };
}
