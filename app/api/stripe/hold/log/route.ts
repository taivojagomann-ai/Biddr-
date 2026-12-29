import { z } from "@/lib/zod";
import { getServerSupabase } from "@/lib/supabase/server";
import { jsonError } from "@/lib/holds";

export const runtime = "nodejs";

const Body = z.object({
  paymentIntentId: z.string().regex(/^pi_[A-Za-z0-9_]+$/).optional(),
  code: z.string().max(100).optional(),
  type: z.string().max(100).optional(),
  declineCode: z.string().max(100).optional(),
  message: z.string().max(500).optional(),
});

/**
 * The browser reports a card check that Stripe refused (confirmPayment), so the underlying Stripe error code and
 * message reach the server log. Only for signed-in members; nothing is stored or returned.
 */
export async function POST(req: Request): Promise<Response> {
  const { data: { user } } = await getServerSupabase().auth.getUser();
  if (!user) return jsonError("Sign in to continue.", 401);
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Invalid report.", 400);
  console.error("hold card check failed in the browser: Stripe error", JSON.stringify({ userId: user.id, ...parsed.data }));
  return Response.json({ ok: true });
}
