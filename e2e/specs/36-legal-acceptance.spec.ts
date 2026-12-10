// Area 36: legal acceptances (migration 0045).
// - A bid needs the Bidding Terms section 7 confirmation for that auction (database rule + bid dialog).
// - The Terms and Privacy Policy can be accepted again after a change (legal_status / accept_legal).
// - A listing records the Terms acceptance; an auction remembers which texts applied.
import { test, expect, signIn } from "../support/fixtures";
import {
  authorizeHold, createAuction, createUser, premiumOf, service,
} from "../support/factory";

import { userDb } from "../support/supabase";
test.skip(({ isMobile }) => isMobile, "server checks");

test.describe("withdrawal confirmation (Bidding Terms section 7)", () => {
  test("the database refuses a bid without it, and takes it after", async () => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, startingBid: 5_000 });
    const user = await createUser({ verifiedBidder: true });
    await authorizeHold(user, a.id, premiumOf(5_000) * 2);
    const client = await userDb(user.email);

    const refused = await client.rpc("place_bid", { p_auction_id: a.id, p_amount: 5_000 });
    expect(refused.error?.message).toBe("WITHDRAWAL_ACK_REQUIRED");

    const ack = await client.rpc("acknowledge_withdrawal", { p_auction: a.id });
    expect(ack.error).toBeNull();
    // Twice is fine: one confirmation per auction.
    expect((await client.rpc("acknowledge_withdrawal", { p_auction: a.id })).error).toBeNull();
    const rows = await service().from("legal_acceptances").select("id").eq("user_id", user.id).eq("auction_id", a.id).eq("context", "bidding_withdrawal");
    expect(rows.data).toHaveLength(1);

    const placed = await client.rpc("place_bid", { p_auction_id: a.id, p_amount: 5_000 });
    expect(placed.error).toBeNull();
  });

  test("the bid dialog asks for it, once per auction", async ({ page, context }) => {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({ seller, startingBid: 5_000 });
    const user = await createUser({ verifiedBidder: true });
    await authorizeHold(user, a.id, 3_500);
    await signIn(context, user);
    await page.goto(`/auctions/${a.id}`);
    await page.getByRole("button", { name: /^(Bid €[\d,]+|Place bid)$/ }).locator("visible=true").first().click();
    const dialog = page.getByRole("dialog", { name: "Confirm your bid" });
    const place = dialog.getByRole("button", { name: /^Place bid of/ });
    const box = dialog.getByRole("checkbox", { name: /right of withdrawal ends when the auction ends/ });
    await expect(box).toBeVisible();
    await expect(place).toBeDisabled();
    await box.check();
    await expect(place).toBeEnabled();
    await place.click();
    await expect(page.getByRole("dialog", { name: "You have the high bid" })).toBeVisible();
  });
});

test.describe("accepting changed texts", () => {
  test("a published Terms text asks members to accept it again, once", async () => {
    const user = await createUser();
    const client = await userDb(user.email);
    const before = await client.rpc("legal_status");
    const db = service();
    const { data: doc, error } = await db.from("legal_documents").insert({ doc: "terms" }).select("id").single<{ id: string }>();
    expect(error).toBeNull();
    try {
      const during = await client.rpc("legal_status");
      expect(before.data?.needs_reaccept).toBe(false);
      expect(during.data?.needs_reaccept).toBe(true);
      expect(during.data?.docs).toContain("terms");

      expect((await client.rpc("accept_legal", { p_docs: ["terms", "privacy"], p_context: "reaccept" })).error).toBeNull();
      const after = await client.rpc("legal_status");
      expect(after.data?.needs_reaccept).toBe(false);
      const rows = await db.from("legal_acceptances").select("document_id").eq("user_id", user.id).eq("doc", "terms").eq("context", "reaccept");
      expect(rows.data?.[0]?.document_id).toBe(doc!.id);
    } finally {
      await db.from("legal_documents").delete().eq("id", doc!.id);
    }
  });

  test("a text that applies later doesn't ask yet", async () => {
    const user = await createUser();
    const client = await userDb(user.email);
    const db = service();
    const { data: doc } = await db.from("legal_documents").insert({ doc: "privacy", effective_at: new Date(Date.now() + 15 * 24 * 3_600_000).toISOString() }).select("id").single<{ id: string }>();
    try {
      const status = await client.rpc("legal_status");
      expect(status.data?.needs_reaccept).toBe(false);
    } finally {
      await db.from("legal_documents").delete().eq("id", doc!.id);
    }
  });

  test("only Terms and Privacy can be accepted this way", async () => {
    const user = await createUser();
    const client = await userDb(user.email);
    const res = await client.rpc("accept_legal", { p_docs: ["bidding"], p_context: "reaccept" });
    expect(res.error).not.toBeNull();
  });
});

test.describe("sign-up and listing", () => {
  test("a new member has to tick the box on the profile page", async ({ page, context }) => {
    const user = await createUser({ complete: false });
    await signIn(context, user);
    await page.goto("/account/setup");
    await expect(page.getByLabel(/I am 18 or older and I accept the Terms and Conditions/)).toBeVisible();
  });

  test("an auction remembers the texts that applied when it was scheduled", async () => {
    const db = service();
    const { data: terms } = await db.from("legal_documents").insert({ doc: "terms" }).select("id").single<{ id: string }>();
    try {
      const seller = await createUser({ role: "seller" });
      const a = await createAuction({ seller, startingBid: 5_000 });
      const { data } = await db.from("auctions").select("terms_document_id").eq("id", a.id).single<{ terms_document_id: string | null }>();
      expect(data?.terms_document_id).toBe(terms!.id);
    } finally {
      await db.from("legal_documents").delete().eq("id", terms!.id);
    }
  });
});
