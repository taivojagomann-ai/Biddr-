// Area 52: who may call which database function through the API (DECISIONS.md point 55, migration 0058).
// Trigger and server-only functions are closed to signed-out and signed-in callers; the functions meant for
// members refuse a signed-out caller and a member who is not a party; the public ones leak nothing private.
import { test, expect } from "../support/fixtures";
import { bid, createAuction, createUser, iso, readyBidder, service, HOUR, DAY } from "../support/factory";
import { anonDb, userDb } from "../support/supabase";

const NOBODY = "00000000-0000-4000-8000-000000000000";
const denied = (error: { code?: string; message?: string } | null) => {
  expect(error, "should have been refused").not.toBeNull();
  expect(`${error?.code} ${error?.message}`).toMatch(/42501|permission denied|PGRST202|Could not find/i);
};

test.describe("RPC access (migration 0058)", () => {
  test("trigger and server-only functions are not callable by anon or a signed-in member", async () => {
    const member = await createUser();
    const db = await userDb(member.email);
    for (const fn of [
      "notifications_on_bid", "notifications_on_comment", "bids_require_bidder", "bids_require_fee_paid",
      "bids_refuse_when_paused", "auctions_require_seller", "buyer_payment_on_sold", "comments_set_flags",
      "conversation_on_paid", "handle_new_user", "messages_mask_contacts", "post_auction_on_status",
      "watchlist_on_bid", "watchlist_count", "advance_auction_states", "notifications_email_now",
      "conversation_read_only_at", "security_audit",
    ]) {
      denied((await anonDb().rpc(fn)).error);
      denied((await db.rpc(fn)).error);
    }
  });

  test("the audit finds nothing: search_path set everywhere, nothing exposed that is not on the list", async () => {
    const { data, error } = await service().rpc("security_audit");
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  test("the cron job's function still works for the server", async () => {
    expect((await service().rpc("advance_auction_states")).error).toBeNull();
  });

  test("member functions refuse a signed-out caller", async () => {
    const anon = anonDb();
    const calls: [string, Record<string, unknown>][] = [
      ["place_bid", { p_auction_id: NOBODY, p_amount: 1000 }],
      ["send_message", { p_conversation: NOBODY, p_body: "hello" }],
      ["share_phone", { p_conversation: NOBODY }],
      ["start_conversation", { p_auction: NOBODY, p_topic: "question", p_body: "hello there my friend" }],
      ["mark_conversation_read", { p_conversation: NOBODY }],
      ["conversation_state", { p_conversation: NOBODY }],
      ["legal_status", {}],
      ["bidder_status", {}],
      ["accept_legal", { p_docs: ["terms"], p_context: "signup" }],
      ["seller_withdraw", { p_auction_id: NOBODY, p_reason: "x" }],
      ["post_auction_offer", { p_auction_id: NOBODY, p_amount: 1000 }],
      ["post_auction_decline", { p_auction_id: NOBODY }],
      ["post_auction_accept", { p_offer_id: NOBODY }],
      ["post_auction_next_bidder", { p_auction_id: NOBODY }],
    ];
    for (const [fn, args] of calls) denied((await anon.rpc(fn, args)).error);
  });

  test("another member cannot act on a conversation or a listing that is not theirs", async () => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, startingBid: 1_000, endsAt: iso(DAY) });
    const buyer = await readyBidder(a.id);
    const outsider = await createUser();
    const sdb = await userDb(seller.email);
    const bdb = await userDb(buyer.email);
    const odb = await userDb(outsider.email);

    const started = await bdb.rpc("start_conversation", { p_auction: a.id, p_topic: "question", p_body: "Is the service history complete?" });
    expect(started.error).toBeNull();
    const id = started.data as string;
    expect(id).toBeTruthy();

    // The parties see the state; an outsider gets nothing back.
    expect((await bdb.rpc("conversation_state", { p_conversation: id })).data).not.toBeNull();
    expect((await sdb.rpc("conversation_state", { p_conversation: id })).data).not.toBeNull();
    expect((await odb.rpc("conversation_state", { p_conversation: id })).data).toBeNull();

    for (const [fn, args] of [
      ["send_message", { p_conversation: id, p_body: "hi" }],
      ["share_phone", { p_conversation: id }],
      ["report_conversation", { p_conversation: id, p_reason: "spam" }],
      ["conversation_shared_phones", { p_conversation: id }],
      ["seller_withdraw", { p_auction_id: a.id, p_reason: "x" }],
      ["seller_request_withdrawal", { p_auction_id: a.id, p_reason: "a reason that is long enough" }],
      ["post_auction_next_bidder", { p_auction_id: a.id }],
    ] as [string, Record<string, unknown>][]) {
      const r = await odb.rpc(fn, args);
      expect(r.error, `${fn} by an outsider`).not.toBeNull();
    }
    // The outsider's messages went nowhere.
    const { data: msgs } = await service().from("messages").select("id").eq("conversation_id", id).eq("sender_id", outsider.id);
    expect(msgs).toEqual([]);
    // A buyer is not the seller either.
    expect((await bdb.rpc("seller_withdraw", { p_auction_id: a.id, p_reason: "x" })).error).not.toBeNull();
  });

  test("the bid history shows no user ids, and marks only the caller's own bids", async () => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, startingBid: 1_000, minIncrement: 100, endsAt: iso(2 * HOUR) });
    const first = await readyBidder(a.id);
    const second = await readyBidder(a.id);
    expect((await bid(first, a.id, 1_000)).error).toBeNull();
    expect((await bid(second, a.id, 1_100)).error).toBeNull();

    const forAnon = await anonDb().rpc("get_bid_history", { p_auction_id: a.id });
    const mine = await (await userDb(first.email)).rpc("get_bid_history", { p_auction_id: a.id });
    for (const res of [forAnon, mine]) {
      expect(res.error).toBeNull();
      const rows = res.data as Record<string, unknown>[];
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(Object.keys(row).sort()).toEqual(["amount", "country", "created_at", "id", "is_mine", "username"]);
        expect(JSON.stringify(row)).not.toContain(first.id);
        expect(JSON.stringify(row)).not.toContain(second.id);
        expect(JSON.stringify(row)).not.toContain("@");
      }
    }
    expect((forAnon.data as { is_mine: boolean }[]).every((r) => r.is_mine === false)).toBe(true);
    expect((mine.data as { amount: number; is_mine: boolean }[]).map((r) => [r.amount, r.is_mine])).toEqual([[1_100, false], [1_000, true]]);
  });

  test("search suggestions for a signed-out visitor carry no private data", async () => {
    const { data, error } = await anonDb().rpc("search_suggestions", { p_query: "bmw" });
    expect(error).toBeNull();
    for (const row of (data ?? []) as Record<string, unknown>[]) {
      expect(Object.keys(row).sort()).toEqual(["label", "listing_count", "make", "model", "variant"]);
    }
  });
});
