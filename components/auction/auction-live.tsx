"use client";
import { rpcRows } from "@/lib/supabase/rpc-rows";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { RealtimePostgresInsertPayload, RealtimePostgresUpdatePayload } from "@supabase/supabase-js";
import { BidBox, type BidUiState } from "./bid-box";
import { BidHistory } from "./bid-history";
import { BidModal } from "./bid-modal";
import { Comments } from "./comments";
import { StickyBidBar } from "./sticky-bid-bar";
import { TimerAnnouncer } from "./timer-announcer";
import { WinConfetti } from "./win-confetti";
import type { ContactLink } from "./contact-seller";
import { getBrowserSupabase, realtimeAuthReady } from "@/lib/supabase/client";
import { formatEur } from "@/lib/format";
import { minNextBid } from "@/lib/pricing";
import { bidsWithoutAmounts, forViewer, pricesHidden } from "@/lib/price-visibility";
import { setWatchCount } from "@/lib/client/watch-store";
import { PREVIEW_TEXT } from "@/lib/listing-preview";
import { COMMENT_COLUMNS, type Auction, type BidHistoryRow, type CommentRow, type PlaceBidResult } from "@/lib/types";

interface AuctionLiveProps {
  initialAuction: Auction;
  initialBids: BidHistoryRow[];
  initialComments: CommentRow[];
  userId: string | null;
  /** What is held on the member's card for this auction (euros), or null. */
  initialHeldEur: number | null;
  /** Signed-in user has a username and country (the comments trigger requires both). */
  canComment: boolean;
  initialWatching: boolean;
  initialNow: number;
  /** "Contact seller" for the phone bid bar (null when not offered). */
  contact?: ContactLink | null;
  /**
   * Seller's preview of an unpublished listing: no bidding, no questions, no Realtime,
   * and nothing is read or written after the first render.
   */
  preview?: boolean;
  /** Server-rendered, non-interactive sections (gallery, specs, video) */
  children: React.ReactNode;
}

/**
 * Owns all live state on the auction page. One Realtime channel per page:
 * - auctions UPDATE (filtered to this id): price, count, end time, status
 * - comments INSERT (filtered to this auction)
 * On every (re)subscribe we refetch, so updates missed while offline aren't lost.
 */
export function AuctionLive({
  initialAuction, initialBids, initialComments, userId, initialHeldEur, canComment, initialWatching, initialNow, preview = false, contact = null, children,
}: AuctionLiveProps) {
  const supabase = getBrowserSupabase();
  const router = useRouter();
  const searchParams = useSearchParams();

  const [auction, setAuction] = useState(initialAuction);
  const [bids, setBids] = useState(initialBids);
  // Set when the bank turned down the card check after a 3-D Secure redirect.
  const [holdDeclined, setHoldDeclined] = useState(false);
  const [comments, setComments] = useState(initialComments);
  const [heldEur, setHeldEur] = useState<number | null>(initialHeldEur);
  const [amount, setAmount] = useState(() => minNextBid(initialAuction));
  const [modalOpen, setModalOpen] = useState(false);
  const [flash, setFlash] = useState(false);
  const [justExtended, setJustExtended] = useState(false);
  const [wasOutbid, setWasOutbid] = useState(false);
  // One polite live region for the whole page, so each change is announced once,
  // on phones (no sidebar) as well as desktop.
  const [announcement, setAnnouncement] = useState("");

  const prev = useRef(initialAuction);

  const refreshBids = useCallback(async () => {
    const { data } = await rpcRows<BidHistoryRow>(supabase.rpc("get_bid_history", { p_auction_id: initialAuction.id, p_limit: 100 }));
    // A signed-out visitor never keeps amounts of a closed auction (0038 already leaves them out).
    if (data) setBids(pricesHidden(prev.current.status, Boolean(userId)) ? bidsWithoutAmounts(data) : data);
  }, [supabase, initialAuction.id, userId]);

  const applyAuction = useCallback((incoming: Auction) => {
    // Signed out and the auction has closed: no amounts (DECISIONS.md point 9).
    const next = forViewer(incoming, Boolean(userId));
    const before = prev.current;
    const messages: string[] = [];
    if (next.bid_count > before.bid_count && next.current_bid) {
      messages.push(next.leading_bidder_id === userId ? `Your bid of ${formatEur(next.current_bid)} is the high bid.` : `New bid: ${formatEur(next.current_bid)}.`);
    }
    if (next.bid_count > before.bid_count) {
      setFlash(true);
      setTimeout(() => setFlash(false), 700);
      void refreshBids();
      // Keep the input at or above the new minimum unless the user already typed more.
      setAmount((a) => Math.max(a, minNextBid(next)));
    }
    if (before.ends_at && next.ends_at && new Date(next.ends_at) > new Date(before.ends_at) && before.status === "live") {
      setJustExtended(true);
      setTimeout(() => setJustExtended(false), 8000);
    }
    if (userId && before.leading_bidder_id === userId && next.leading_bidder_id !== userId) {
      setWasOutbid(true);
      messages.unshift("You've been outbid.");
    }
    if (before.status !== next.status && next.status !== "live") {
      // The server has settled it: say the result, and ask for fresh server data (the contact and payment parts of the page).
      messages.push(userId && next.status === "sold" && next.leading_bidder_id === userId && next.sold_via !== "post_auction" ? "You won the auction" : "Auction ended");
      if (!preview) router.refresh();
    }
    if (messages.length) setAnnouncement(messages.join(" "));
    if (next.price_hidden && !before.price_hidden) setBids((list) => bidsWithoutAmounts(list));
    prev.current = next;
    if (typeof next.watch_count === "number") setWatchCount(next.id, next.watch_count);
    setAuction(next);
  }, [refreshBids, userId, preview, router]);

  const refetchAll = useCallback(async () => {
    const { data } = await supabase.from("auctions").select("*").eq("id", initialAuction.id).single<Auction>();
    if (data) applyAuction(data);
    void refreshBids();
  }, [supabase, initialAuction.id, applyAuction, refreshBids]);

  useEffect(() => {
    if (preview) return;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let cancelled = false;
    // Join with the member's token, or RLS hides the closing update (0038).
    void realtimeAuthReady().then(() => {
      if (cancelled) return;
      channel = supabase
      .channel(`auction:${initialAuction.id}`)
      .on("postgres_changes",
        { event: "UPDATE", schema: "public", table: "auctions", filter: `id=eq.${initialAuction.id}` },
        (payload: RealtimePostgresUpdatePayload<Auction>) => applyAuction(payload.new))
      .on("postgres_changes",
        { event: "INSERT", schema: "public", table: "comments", filter: `auction_id=eq.${initialAuction.id}` },
        async (payload: RealtimePostgresInsertPayload<{ id: string }>) => {
          // The payload has no author; fetch the row with its profile join.
          const { data } = await supabase.from("comments").select(COMMENT_COLUMNS).eq("id", payload.new.id).single<CommentRow>();
          if (data) setComments((list) => (list.some((c) => c.id === data.id) ? list : [...list, data]));
        })
      .subscribe((status) => {
        if (status === "SUBSCRIBED") void refetchAll();
      });
    });

    return () => {
      cancelled = true;
      if (channel) void supabase.removeChannel(channel);
    };
  }, [supabase, initialAuction.id, applyAuction, refetchAll, preview]);

  // A new server render (router.refresh) brings a newer status: take it over.
  useEffect(() => {
    if (initialAuction.status === prev.current.status) return;
    applyAuction(initialAuction);
    setBids(initialBids);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the server sends a new auction
  }, [initialAuction]);

  // When the clock runs out the page asks the server to settle this auction at once (DECISIONS.md point 46) and
  // refreshes, so the result shows within a second or two instead of waiting for the database's once-a-minute job. If
  // that isn't enough it keeps asking every 2 s, then every 10 s. Signed out, Realtime doesn't send a closed auction
  // (0038), so this is how the result arrives (without amounts); signed in it is the safety net for a missed update.
  useEffect(() => {
    if (preview || auction.status !== "live" || !auction.ends_at || auction.paused_at) return;
    const endsAt = Date.parse(auction.ends_at);
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      if (tries++ >= 16) return;
      try {
        await fetch(`/api/auctions/${auction.id}/settle`, { method: "POST" });
      } catch {
        /* offline: the refresh below and the next try still run */
      }
      router.refresh();
      timer = setTimeout(check, tries < 5 ? 2_000 : 10_000);
    };
    timer = setTimeout(check, Math.max(0, endsAt - Date.now()) + 500);
    return () => clearTimeout(timer);
  }, [preview, auction.id, auction.status, auction.ends_at, auction.paused_at, router]);

  // Returning from a 3-D Secure redirect: record the hold, then reopen the modal at
  // "Confirm your bid". If the bank said no, say so (nothing was held).
  useEffect(() => {
    const piId = searchParams.get("payment_intent");
    if (preview || searchParams.get("hold") !== "return" || !piId) return;
    void (async () => {
      const res =
        searchParams.get("redirect_status") === "failed"
          ? null
          : await fetch("/api/stripe/hold/confirm", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ paymentIntentId: piId }),
            }).catch(() => null);
      router.replace(`/auctions/${initialAuction.id}`, { scroll: false });
      if (res?.ok) {
        setHoldDeclined(false);
        const body = (await res.json().catch(() => null)) as { amountEur?: number } | null;
        setHeldEur(body?.amountEur ?? 1);
        setModalOpen(true);
      } else {
        setHoldDeclined(true);
      }
    })();
  }, [searchParams, router, initialAuction.id, preview]);

  const onBidPlaced = useCallback((r: PlaceBidResult) => {
    setWasOutbid(false);
    // Optimistic merge; the Realtime UPDATE will confirm the same values.
    applyAuction({ ...prev.current, current_bid: r.current_bid, bid_count: r.bid_count, ends_at: r.ends_at, leading_bidder_id: userId });
    setAmount(r.min_next);
  }, [applyAuction, userId]);

  const isLeading = Boolean(userId && auction.leading_bidder_id === userId);

  const ui: BidUiState = {
    auction, amount, setAmount, onPlaceBid: () => setModalOpen(true),
    isLeading, wasOutbid, justExtended, flash, initialNow,
    userId, watching: initialWatching, preview, contact,
  };

  return (
    <>
      {holdDeclined ? (
        <p role="alert" className="mb-6 rounded-md border border-signal/60 bg-signal/10 px-3 py-2 text-sm">
          Your bank didn&apos;t approve the card hold, so nothing was held. Select the bid button to try again, or use another
          card.
        </p>
      ) : null}
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="flex min-w-0 flex-col gap-10">
          {children}
          <div className="lg:hidden"><BidHistory bids={bids} initialNow={initialNow} priceHidden={Boolean(auction.price_hidden)} /></div>
          <Comments auctionId={auction.id} sellerId={auction.seller_id} comments={comments} currentUserId={userId} canComment={canComment}
            initialNow={initialNow} closedReason={preview ? PREVIEW_TEXT.comments : undefined}
            onPosted={(c) => setComments((list) => (list.some((x) => x.id === c.id) ? list : [...list, c]))} />
        </div>

        <aside className="hidden lg:block">
          <div className="sticky top-20 flex flex-col gap-4">
            <BidBox {...ui} />
            <BidHistory bids={bids} initialNow={initialNow} priceHidden={Boolean(auction.price_hidden)} />
          </div>
        </aside>
      </div>

      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {preview ? null : <TimerAnnouncer endsAt={auction.ends_at} live={auction.status === "live" && !auction.paused_at} initialNow={initialNow} />}
      {userId && auction.status === "sold" && auction.leading_bidder_id === userId && auction.sold_via !== "post_auction" && !auction.price_hidden && !preview ? (
        <WinConfetti auctionId={auction.id} userId={userId} endsAt={auction.ends_at} />
      ) : null}

      <StickyBidBar {...ui} />

      {preview ? null : (
        <BidModal
          open={modalOpen}
          onOpenChange={setModalOpen}
          auction={auction}
          amount={amount}
          setAmount={setAmount}
          userId={userId}
          heldEur={heldEur}
          onHoldChange={(amountEur) => setHeldEur(amountEur)}
          onBidPlaced={onBidPlaced}
        />
      )}
    </>
  );
}
