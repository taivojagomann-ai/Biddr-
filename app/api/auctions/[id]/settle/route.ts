import { revalidatePath } from "next/cache";
import { uuidString, z } from "@/lib/zod";
import { getAdminSupabase } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Settles one auction right after its end time (DECISIONS.md point 46). The database closes auctions with
 * advance_auction_states() once a minute; the auction page calls this at 0:00 so the result (sold, reserve not met, ended)
 * appears within a second or two instead of up to a minute later. Open to everyone, signed out too: it takes no input
 * but the id, does nothing unless the auction is live, not paused and past its end time, and then runs the very same
 * function as the schedule (idempotent: rows already taken by another run are skipped), so a visitor can never close an
 * auction early or change a result. Bidding rules, fees and settlement are untouched.
 */
export async function POST(_req: Request, props: { params: Promise<{ id: string }> }): Promise<Response> {
  const params = await props.params;
  if (!uuidString().safeParse(params.id).success) return Response.json({ error: "Unknown auction." }, { status: 400 });
  const admin = getAdminSupabase();
  const { data: before } = await admin
    .from("auctions")
    .select("status,ends_at,paused_at")
    .eq("id", params.id)
    .maybeSingle<{ status: string; ends_at: string | null; paused_at: string | null }>();
  if (!before) return Response.json({ error: "Unknown auction." }, { status: 404 });

  const due = before.status === "live" && !before.paused_at && before.ends_at !== null && Date.parse(before.ends_at) <= Date.now();
  if (!due) return Response.json({ status: before.status, settled: false });

  const { error } = await admin.rpc("advance_auction_states");
  if (error) return Response.json({ error: "Couldn't settle the auction right now." }, { status: 503 });

  const { data: after } = await admin.from("auctions").select("status").eq("id", params.id).maybeSingle<{ status: string }>();
  const status = after?.status ?? before.status;
  const settled = status !== "live";
  if (settled) {
    revalidatePath("/");
    revalidatePath(`/auctions/${params.id}`);
    revalidatePath("/account/purchases");
  }
  return Response.json({ status, settled });
}
