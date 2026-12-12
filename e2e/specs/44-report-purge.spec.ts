// Area 44: the seller's inspection and history report files are deleted 12 months after the auction ended
// (migration 0052, DECISIONS.md point 29). The listing keeps the note "Report provided. File removed after 12 months."
// and the "Dealer inspected" badge. An auction with an open dispute is skipped until everything is closed.
import Stripe from "stripe";
import { test, expect } from "../support/fixtures";
import { APP_URL, CRON_SECRET, STRIPE_WEBHOOK_SECRET } from "../support/env";
import { createAuction, createUser, DAY, iso, service, setAuction, setPrivate } from "../support/factory";
import { soldAuction } from "../support/premium";

test.describe.configure({ mode: "serial" });
test.skip(({ isMobile }) => isMobile, "no screen involved: runs once");

const NOTE = "Report provided. File removed after 12 months.";

async function runPurge(request: import("@playwright/test").APIRequestContext) {
  const res = await request.get(`${APP_URL}/api/reports/purge`, { headers: { authorization: `Bearer ${CRON_SECRET}` } });
  expect(res.status()).toBe(200);
  return (await res.json()) as { due: number; purged: number; failed: number };
}

/** An auction that ended `days` ago, with a dealer report, a history report and a public copy in storage. */
async function withReports(days: number, base?: { id: string; sellerId: string }) {
  let id: string;
  let sellerId: string;
  if (base) {
    ({ id, sellerId } = base);
    await setAuction(id, { starts_at: iso(-(days + 7) * DAY), ends_at: iso(-days * DAY) });
  } else {
    const seller = await createUser({ role: "seller" });
    const a = await createAuction({
      seller, status: "ended", startsAt: iso(-(days + 7) * DAY), endsAt: iso(-days * DAY),
      inspection: { dealer: "Premium Motors, Tallinn", date: "2026-01-10", highlights: ["Brakes checked"] },
    });
    id = a.id;
    sellerId = seller.id;
  }
  const db = service();
  const dealer = `${sellerId}/${id}/dealer-report.pdf`;
  const history = `${sellerId}/${id}/history-report.pdf`;
  const copy = `${id}/public-copy.pdf`;
  const file = new Blob(["%PDF-1.4 test"], { type: "application/pdf" });
  expect((await db.storage.from("inspection-uploads").upload(dealer, file, { upsert: true })).error).toBeNull();
  expect((await db.storage.from("inspection-uploads").upload(history, file, { upsert: true })).error).toBeNull();
  expect((await db.storage.from("inspection-reports").upload(copy, file, { upsert: true })).error).toBeNull();
  const url = db.storage.from("inspection-reports").getPublicUrl(copy).data.publicUrl;
  await setPrivate(id, { dealer_report_paths: [dealer], history_report_paths: [history], history_report_provided: true });
  await setAuction(id, { inspection_report_url: url, inspection_type: "authorised_dealer", history_report_verified: true });
  return { id, sellerId, dealer, history, copy };
}

async function exists(bucket: string, path: string) {
  const dir = path.slice(0, path.lastIndexOf("/"));
  const name = path.slice(path.lastIndexOf("/") + 1);
  const { data } = await service().storage.from(bucket).list(dir, { search: name });
  return Boolean(data?.some((o) => o.name === name));
}

async function purgedAt(id: string) {
  return ((await service().from("auction_private").select("reports_purged_at").eq("auction_id", id).single()).data as { reports_purged_at: string | null }).reports_purged_at;
}

test("after 12 months the files go, the note and the badge stay; a recent auction is left alone", async ({ page, request }) => {
  const old = await withReports(400);
  const recent = await withReports(300);

  const result = await runPurge(request);
  expect(result.failed).toBe(0);
  expect(await purgedAt(old.id)).not.toBeNull();
  expect(await exists("inspection-uploads", old.dealer)).toBe(false);
  expect(await exists("inspection-uploads", old.history)).toBe(false);
  expect(await exists("inspection-reports", old.copy)).toBe(false);
  const { data: priv } = await service().from("auction_private").select("dealer_report_paths, history_report_paths").eq("auction_id", old.id).single();
  expect(priv).toEqual({ dealer_report_paths: [], history_report_paths: [] });
  const { data: pub } = await service().from("auctions").select("inspection_report_url, inspection_report_purged_at, history_report_purged_at, inspection_type").eq("id", old.id).single();
  expect(pub).toMatchObject({ inspection_report_url: null, inspection_type: "authorised_dealer" });
  expect(pub!.inspection_report_purged_at).toBeTruthy();
  expect(pub!.history_report_purged_at).toBeTruthy();

  // The public page: the note, and the badge is still there.
  await page.goto(`/auctions/${old.id}`);
  await expect(page.locator('[data-report-purged="inspection"]')).toHaveText(NOTE);
  await expect(page.locator('[data-report-purged="history"]')).toHaveText(NOTE);
  await expect(page.getByText("Dealer inspected").first()).toBeVisible();

  // Under 12 months: untouched.
  expect(await purgedAt(recent.id)).toBeNull();
  expect(await exists("inspection-uploads", recent.dealer)).toBe(true);
  await page.goto(`/auctions/${recent.id}`);
  await expect(page.locator("[data-report-purged]")).toHaveCount(0);

  // Running it again does nothing more.
  expect((await runPurge(request)).purged).toBe(0);
});

test.describe("an open dispute stops the purge until it is closed", () => {
  const cases: { name: string; open: (a: { id: string; sellerId: string }) => Promise<() => Promise<void>> }[] = [
    {
      name: "a seller cancellation case",
      open: async (a) => {
        const { data } = await service().from("cancellation_cases").insert({ seller_id: a.sellerId, auction_id: a.id, reason: "withdrawn_active", status: "invoiced", fee_eur: 350 }).select("id").single();
        return async () => void (await service().from("cancellation_cases").update({ status: "paid" }).eq("id", data!.id));
      },
    },
    {
      name: "an unresolved listing report",
      open: async (a) => {
        const { data } = await service().from("listing_reports").insert({ auction_id: a.id, reporter_email: "reporter@example.test", reason: "fraud_or_misleading", explanation: "The mileage in the listing does not match the photos of the dashboard." }).select("id").single();
        return async () => void (await service().from("listing_reports").update({ status: "resolved", decision: "no_action", decision_note: "Checked.", decided_at: new Date().toISOString() }).eq("id", data!.id));
      },
    },
    {
      name: "a payment dispute (chargeback)",
      open: async (a) => {
        const id = `dp_e2e_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        await service().from("payment_disputes").insert({ id, auction_id: a.id, status: "needs_response", is_open: true });
        return async () => void (await service().from("payment_disputes").update({ status: "won", is_open: false, closed_at: new Date().toISOString() }).eq("id", id));
      },
    },
  ];

  for (const c of cases) {
    test(c.name, async ({ request }) => {
      const a = await withReports(400);
      const close = await c.open(a);
      await runPurge(request);
      expect(await purgedAt(a.id)).toBeNull();
      expect(await exists("inspection-uploads", a.dealer)).toBe(true);
      await close();
      await runPurge(request);
      expect(await purgedAt(a.id)).not.toBeNull();
      expect(await exists("inspection-uploads", a.dealer)).toBe(false);
    });
  }

  test("an open \"Report a problem\" case", async ({ request }) => {
    const s = await soldAuction(5_000, "ok");
    const a = await withReports(400, { id: s.auctionId, sellerId: s.seller.id });
    const { data } = await service().from("sale_reports").insert({
      buyer_payment_id: s.paymentId, auction_id: s.auctionId, reporter_id: s.winner.id, reporter_role: "buyer", reason: "not_as_described",
      description: "The car does not match the description in the listing at all.",
    }).select("id").single();
    await runPurge(request);
    expect(await purgedAt(a.id)).toBeNull();
    expect(await exists("inspection-uploads", a.dealer)).toBe(true);
    await service().from("sale_reports").update({ status: "resolved", outcome: "resolved", resolution: "Settled.", resolved_at: new Date().toISOString() }).eq("id", data!.id);
    await runPurge(request);
    expect(await purgedAt(a.id)).not.toBeNull();
  });
});

test("the Stripe webhook keeps disputes: open on creation, closed when it closes", async ({ request }) => {
  const id = `dp_e2e_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const send = async (type: string, status: string) => {
    const payload = JSON.stringify({
      id: `evt_e2e_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      object: "event", type, api_version: "2024-06-20", created: Math.floor(Date.now() / 1000),
      data: { object: { id, object: "dispute", status, payment_intent: null, charge: "ch_e2e_1", metadata: {} } },
    });
    const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret: STRIPE_WEBHOOK_SECRET });
    const res = await request.post(`${APP_URL}/api/stripe/webhook`, { data: payload, headers: { "stripe-signature": signature, "content-type": "application/json" } });
    expect(res.status()).toBe(200);
  };
  await send("charge.dispute.created", "needs_response");
  expect((await service().from("payment_disputes").select("status, is_open").eq("id", id).single()).data).toEqual({ status: "needs_response", is_open: true });
  await send("charge.dispute.closed", "lost");
  expect((await service().from("payment_disputes").select("status, is_open").eq("id", id).single()).data).toEqual({ status: "lost", is_open: false });
});
