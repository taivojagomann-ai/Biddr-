import type { Metadata } from "next";
import { rpcRows } from "@/lib/supabase/rpc-rows";
import { Suspense } from "react";
import { AuctionFeed } from "@/components/auction/auction-feed";
import { AuctionFilters } from "@/components/auction/auction-filters";
import { parseFeedStatus, type FeedStatus } from "@/lib/feed";
import { COUNTRY_NAMES, isEuCountry } from "@/lib/countries";
import { parseSearchQuery } from "@/lib/search";
import { SITE_INTRO } from "@/lib/site";
import { getAdminSupabase, getServerSupabase } from "@/lib/supabase/server";
import { forViewer } from "@/lib/price-visibility";
import { isPastEnd, stillRunningFilter } from "@/lib/auction-end";
import { AUCTION_CARD_COLUMNS, type AuctionCard, type AuctionSearchRow, type Country } from "@/lib/types";
import { FEATURED_COLUMNS, FEATURED_WINDOW_MS, pickFeatured, type FeaturedCard } from "@/lib/featured";

export const dynamic = "force-dynamic";

// Link previews for the home page (the default description comes from the root layout).
export const metadata: Metadata = {
  openGraph: { type: "website", siteName: "Biddr", title: "Biddr: Cars worth chasing", description: SITE_INTRO, url: "/" },
  twitter: { card: "summary", title: "Biddr: Cars worth chasing", description: SITE_INTRO },
};

type SearchParams = { status?: string; q?: string; country?: string; condition?: string };

const CONDITIONS = ["clean", "restored", "restored_any"] as const;

/** Home page link keeping the given filters; empty values are left out. */
function homeHref(values: Record<string, string | null | undefined>): string {
  const next = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value) next.set(key, value);
  const qs = next.toString();
  return qs ? `/?${qs}` : "/";
}

export default async function HomePage(props: { searchParams: Promise<SearchParams> }) {
  const searchParams = await props.searchParams;
  const supabase = getServerSupabase();
  const status = parseFeedStatus(searchParams.status);
  const q = parseSearchQuery(searchParams.q);
  const country = isEuCountry(searchParams.country) ? searchParams.country : null;
  // URL values kept for old links: restored = accident repaired and dealer inspected; restored_any = every accident-repaired car.
  const condition = CONDITIONS.find((c) => c === searchParams.condition) ?? null;
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const { data: { user } } = await supabase.auth.getUser();
  // Past results stay public, but a signed-out visitor can't read closed auctions from the
  // database (0038): the server reads them with the service role and removes every amount
  // before anything is sent (DECISIONS.md point 9). Only past-results reads use it.
  const pastDb = user ? supabase : getAdminSupabase();

  let data: AuctionCard[] | null;
  let error: unknown;
  let count: number | null;
  // With a search, how many past results exist (offered when the tab has none).
  let pastCount = 0;

  if (q) {
    // search_auctions (0012): every word must match, ordered like the tab with exact
    // model matches first; RLS applies (security invoker).
    const searchTab = (tab: FeedStatus, limit: number) =>
      rpcRows<AuctionSearchRow>(
        (tab === "past" ? pastDb : supabase)
          .rpc("search_auctions", {
            p_query: q, p_tab: tab, p_country: country, p_condition: condition, p_limit: limit, p_offset: 0,
          })
          .order("sort_rank", { ascending: true }),
      );
    const res = await searchTab(status, 48);
    error = res.error;
    data = (res.data ?? []).map(({ sort_rank: _rank, total_count: _total, ...card }) => card);
    count = res.data?.[0] ? Number(res.data[0].total_count) : 0;
    if (status === "live" || status === "newest" || status === "ending") {
      // Same rule as the lists below: a live auction past its end time is over.
      const before = data.length;
      data = data.filter((a) => !isPastEnd(a, now));
      count = Math.max(data.length, count - (before - data.length));
    }
    if (!error && count === 0 && status !== "past") {
      const past = await searchTab("past", 1);
      pastCount = past.data?.[0] ? Number(past.data[0].total_count) : 0;
    }
  } else {
    // count: total matches for the tab (the grid shows up to 48), for the heading and announcement.
    let query = (status === "past" ? pastDb : supabase).from("auctions").select(AUCTION_CARD_COLUMNS, { count: "exact" }).limit(48);

    switch (status) {
      // The database closes auctions once a minute: until it has, a live auction past its end time is already over
      // and stays out of these lists (DECISIONS.md point 45). Paused ones stay.
      case "live":
        query = query.eq("status", "live").or(stillRunningFilter(nowIso)).order("ends_at", { ascending: true });
        break;
      case "newest":
        // When bidding opened, not when the car was submitted.
        query = query.eq("status", "live").or(stillRunningFilter(nowIso)).order("starts_at", { ascending: false });
        break;
      case "ending":
        query = query
          .eq("status", "live")
          .or(stillRunningFilter(nowIso))
          .lte("ends_at", new Date(now + 24 * 3600 * 1000).toISOString())
          .order("ends_at", { ascending: true });
        break;
      case "upcoming":
        query = query.eq("status", "upcoming").order("starts_at", { ascending: true });
        break;
      case "past":
        query = query.in("status", ["ended", "sold", "reserve_not_met"]).order("ends_at", { ascending: false });
        break;
    }

    if (country) query = query.eq("location_country", country);
    if (condition === "clean") query = query.eq("condition_type", "clean");
    if (condition === "restored") {
      query = query.eq("condition_type", "restored_accident").eq("inspection_type", "authorised_dealer");
    }
    if (condition === "restored_any") query = query.eq("condition_type", "restored_accident");

    const res = await query.returns<AuctionCard[]>();
    ({ data, error, count } = res);
  }
  // search_auctions (0012) doesn't return how a sold car was sold: add it (0039), so a sale
  // agreed after the auction shows as such, at the agreed price.
  const soldIds = (data ?? []).filter((a) => a.status === "sold" && a.sold_via === undefined).map((a) => a.id);
  if (soldIds.length) {
    const { data: sales } = await pastDb
      .from("auctions")
      .select("id, sold_via, final_price")
      .in("id", soldIds)
      .returns<Pick<AuctionCard, "id" | "sold_via" | "final_price">[]>();
    const saleOf = new Map((sales ?? []).map((s) => [s.id, s]));
    data = (data ?? []).map((a) => (saleOf.has(a.id) ? { ...a, ...saleOf.get(a.id)! } : a));
  }
  // Signed out: no amounts for closed auctions, whichever way they were read.
  data = data?.map((a) => forViewer(a, Boolean(user))) ?? null;

  // The featured carousel (Live tab without search or filters): premium seats and cars
  // ending within 24 hours (DECISIONS.md point 9).
  const hasAnyFilter = Boolean(q || country || condition);
  let featured: FeaturedCard[] | null = null;
  if (status === "live" && !hasAnyFilter && !error) {
    const nowIso = new Date(now).toISOString();
    const { data: rows } = await supabase
      .from("auctions")
      .select(FEATURED_COLUMNS)
      .eq("status", "live")
      .gt("ends_at", nowIso)
      .or(`ends_at.lte.${new Date(now + FEATURED_WINDOW_MS).toISOString()},premium_seat_until.gt.${nowIso}`)
      .order("bid_count", { ascending: false })
      .order("ends_at", { ascending: true })
      .limit(60)
      .returns<FeaturedCard[]>();
    featured = pickFeatured(rows ?? [], now);
  }

  // Which of the shown cars the signed-in user watches (RLS: own rows only).
  let watchedIds: string[] = [];
  const shownIds = [...new Set([...(data ?? []).map((a) => a.id), ...(featured ?? []).map((a) => a.id)])];
  if (user && shownIds.length) {
    const { data: rows } = await supabase.from("watchlist").select("auction_id").in("auction_id", shownIds);
    watchedIds = (rows ?? []).map((r) => r.auction_id as string);
  }

  const hasFilters = Boolean(q || country || condition);
  const search = q
    ? {
        query: q,
        pastCount,
        pastHref: homeHref({ status: "past", q, country, condition }),
        clearHref: homeHref({ status: status === "live" ? null : status, country, condition }),
      }
    : null;

  // The country filter offers only countries that have listings people can see
  // (plus the one in the address, so it never disappears while selected).
  // Only the country column is read, so the service role is fine for signed-out visitors.
  const { data: countryRows } = await pastDb
    .from("auctions")
    .select("location_country")
    .in("status", ["upcoming", "live", "ended", "sold", "reserve_not_met"])
    .returns<{ location_country: Country }[]>();
  const present = new Set<Country>((countryRows ?? []).map((r) => r.location_country));
  if (country) present.add(country);
  const filterCountries = [...present].sort((a, b) => COUNTRY_NAMES[a].localeCompare(COUNTRY_NAMES[b]));

  return (
    <main className="container flex flex-col gap-6 py-6 pb-16 md:py-10">
      <div className="max-w-2xl">
        <h1 className="font-wide text-3xl font-extrabold tracking-tight md:text-4xl">
          Cars worth chasing
        </h1>
        <p className="mt-2 text-mute">
          {SITE_INTRO}
        </p>
      </div>

      <Suspense>
        <AuctionFilters status={status} countries={filterCountries} />
      </Suspense>

      {error ? (
        <div role="alert" className="rounded-lg border border-line bg-panel p-6">
          <p className="font-semibold">Auctions couldn&apos;t load.</p>
          <p className="mt-1 text-sm text-mute">Refresh the page to try again.</p>
        </div>
      ) : (
        <AuctionFeed
          initial={data ?? []}
          status={status}
          total={count ?? (data ?? []).length}
          initialNow={now}
          featured={featured}
          search={search}
          userId={user?.id ?? null}
          watchedIds={watchedIds}
        />
      )}
    </main>
  );
}
