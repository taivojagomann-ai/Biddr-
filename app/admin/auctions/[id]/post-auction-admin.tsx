import type { SupabaseClient } from "@supabase/supabase-js";
import { LocalDateTime } from "@/components/local-date-time";
import { formatEur } from "@/lib/format";
import { OFFER_STATUS_TEXT, TURN_STATUS_TEXT, type PostAuctionOffer, type PostAuctionTurn } from "@/lib/post-auction-shared";
import { PostAuctionCloseForm } from "./post-auction-close-form";

const CLOSE_REASONS: Record<string, string> = {
  sold: "Sold after the auction",
  expired: "The 7 days ended without a deal",
  withdrawn: "Closed: the listing was withdrawn",
  relisted: "Closed: the car was listed again",
  admin: "Closed by an admin",
};

/**
 * Admin → auction: the post-auction sale (0039). Every turn and offer with times and the
 * outcome; an open window can be closed with a reason (logged).
 */
export async function PostAuctionAdmin({
  db,
  auction,
}: {
  db: SupabaseClient;
  auction: { id: string; seller_id: string; status: string; post_auction_until?: string | null; post_auction_closed_at?: string | null; post_auction_close_reason?: string | null };
}) {
  if (!auction.post_auction_until) {
    return <p className="text-sm text-mute">No sale after the auction: only auctions that end with the reserve not met and at least one bid get the 7-day window.</p>;
  }
  const [{ data: turns }, { data: offers }] = await Promise.all([
    db.from("post_auction_turns").select("*").eq("auction_id", auction.id).order("position").returns<PostAuctionTurn[]>(),
    db.from("post_auction_offers").select("*").eq("auction_id", auction.id).order("created_at").returns<PostAuctionOffer[]>(),
  ]);
  const ids = [...new Set([...(turns ?? []).map((t) => t.bidder_id), auction.seller_id])];
  const { data: people } = await db.from("profiles").select("id, username").in("id", ids).returns<{ id: string; username: string | null }[]>();
  const name = (id: string) => (id === auction.seller_id ? "Seller" : ((people ?? []).find((p) => p.id === id)?.username ?? "Bidder"));
  const open = auction.status === "reserve_not_met" && !auction.post_auction_closed_at && Date.parse(auction.post_auction_until) > Date.now();

  return (
    <div className="space-y-4 text-sm" data-post-auction-admin>
      <p>
        {open ? (
          <>
            <span className="font-semibold">Open</span> until <LocalDateTime iso={auction.post_auction_until} />.
          </>
        ) : (
          <>
            <span className="font-semibold">{CLOSE_REASONS[auction.post_auction_close_reason ?? ""] ?? "Ended"}</span>
            {auction.post_auction_closed_at ? (
              <>
                {" "}
                on <LocalDateTime iso={auction.post_auction_closed_at} />
              </>
            ) : null}
            . The window ran until <LocalDateTime iso={auction.post_auction_until} />.
          </>
        )}
      </p>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[32rem] text-left">
          <caption className="sr-only">Eligible bidders in order</caption>
          <thead className="text-xs text-mute">
            <tr>
              <th scope="col" className="py-1.5 pr-3 font-semibold">#</th>
              <th scope="col" className="py-1.5 pr-3 font-semibold">Bidder</th>
              <th scope="col" className="py-1.5 pr-3 font-semibold">Highest bid</th>
              <th scope="col" className="py-1.5 pr-3 font-semibold">Turn</th>
              <th scope="col" className="py-1.5 font-semibold">Started / ended</th>
            </tr>
          </thead>
          <tbody>
            {(turns ?? []).map((t) => (
              <tr key={t.bidder_id} className="border-t border-line">
                <td className="py-1.5 pr-3 tabular">{t.position}</td>
                <td className="py-1.5 pr-3">{name(t.bidder_id)}</td>
                <td className="py-1.5 pr-3 tabular">{formatEur(t.highest_bid)}</td>
                <td className="py-1.5 pr-3">{TURN_STATUS_TEXT[t.status]}</td>
                <td className="py-1.5 text-mute">
                  {t.started_at ? <LocalDateTime iso={t.started_at} /> : "Not started"}
                  {t.ended_at ? (
                    <>
                      {" / "}
                      <LocalDateTime iso={t.ended_at} />
                    </>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {(offers ?? []).length ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[36rem] text-left">
            <caption className="sr-only">Offers, oldest first</caption>
            <thead className="text-xs text-mute">
              <tr>
                <th scope="col" className="py-1.5 pr-3 font-semibold">When</th>
                <th scope="col" className="py-1.5 pr-3 font-semibold">From → to</th>
                <th scope="col" className="py-1.5 pr-3 font-semibold">Amount</th>
                <th scope="col" className="py-1.5 pr-3 font-semibold">Status</th>
                <th scope="col" className="py-1.5 font-semibold">Expires / answered</th>
              </tr>
            </thead>
            <tbody>
              {(offers ?? []).map((o) => (
                <tr key={o.id} className="border-t border-line">
                  <td className="py-1.5 pr-3 text-mute"><LocalDateTime iso={o.created_at} /></td>
                  <td className="py-1.5 pr-3">{name(o.from_user_id)} → {name(o.to_user_id)}</td>
                  <td className="py-1.5 pr-3 tabular">{formatEur(o.amount)}</td>
                  <td className="py-1.5 pr-3">{OFFER_STATUS_TEXT[o.status]}</td>
                  <td className="py-1.5 text-mute">
                    {o.responded_at ? <LocalDateTime iso={o.responded_at} /> : <LocalDateTime iso={o.expires_at} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-mute">No offers yet.</p>
      )}

      {open ? <PostAuctionCloseForm auctionId={auction.id} /> : null}
    </div>
  );
}
