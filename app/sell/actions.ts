"use server";
import { revalidatePath } from "next/cache";
import {
  PHOTO_SECTION_KEYS,
  draftFolder,
  listingColumns,
  parseSubmission,
  publicBucketPrefix,
  type PhotoSection,
  type SellErrors,
  type SubmitResult,
} from "@/lib/sell";
import { getBusinessProfile } from "@/lib/business-profile";
import { checkReportPaths } from "@/lib/report-files";
import { getAdminSupabase, getServerSupabase } from "@/lib/supabase/server";

const FILE_RE = /^[A-Za-z0-9-]{8,64}\.(webp|jpg)$/;

/** Every photo must be a public URL of our bucket inside <user id>/<draft id>/<section>/. */
function checkPhotoUrls(photos: Record<PhotoSection, string[]>, userId: string, draftId: string): SellErrors {
  const errors: SellErrors = {};
  const base = publicBucketPrefix(process.env.NEXT_PUBLIC_SUPABASE_URL!) + draftFolder(userId, draftId);
  const seen = new Set<string>();
  for (const section of PHOTO_SECTION_KEYS) {
    const prefix = `${base}${section}/`;
    for (const url of photos[section]) {
      const ok = url.startsWith(prefix) && FILE_RE.test(url.slice(prefix.length)) && !seen.has(url);
      seen.add(url);
      if (!ok) {
        errors[`photos.${section}`] = "One of these photos didn't upload correctly. Remove it and add it again.";
        break;
      }
    }
  }
  return errors;
}

export async function submitListing(input: unknown): Promise<SubmitResult> {
  const supabase = getServerSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Your session has expired. Sign in again; your answers are saved on this device." };

  const parsed = parseSubmission(input);
  if (!parsed.success) {
    return Object.keys(parsed.errors).length
      ? { ok: false, errors: parsed.errors }
      : { ok: false, error: "Something in the form is out of date. Reload the page and check each step." };
  }
  const v = parsed.data;

  // A business sells with its business profile (set up once): the company name and registry code
  // always come from the profile, whatever the form sent.
  const business = parsed.ownership.sellerType === "dealer" ? await getBusinessProfile(user.id) : null;
  if (parsed.ownership.sellerType === "dealer" && !business) {
    return { ok: false, errors: { sellerType: "Set up your business profile first (Profile → I sell as a business)." } };
  }

  const photoErrors = checkPhotoUrls(v.photos, user.id, v.draftId);
  if (Object.keys(photoErrors).length) return { ok: false, errors: photoErrors };
  if (v.dealer && !(await checkReportPaths(v.dealer.reportPaths, `${user.id}/${v.draftId}`))) {
    return { ok: false, errors: { reportFiles: "One of the report files didn't upload correctly. Remove it and add it again." } };
  }
  const history = v.historyReport;
  if (history && history.paths.length && !(await checkReportPaths(history.paths, `${user.id}/${v.draftId}`))) {
    return { ok: false, errors: { historyFiles: "One of the history report files didn't upload correctly. Remove it and add it again." } };
  }

  // Normal server client: RLS ("sellers submit drafts") and the column grants apply.
  // status is not in the insert grant; it defaults to 'draft', which the policy requires.
  const { data: auction, error } = await supabase
    .from("auctions")
    .insert({
      seller_id: user.id,
      ...listingColumns(parsed),
      ...(business ? { dealer_name: business.company_name, dealer_registry_code: business.registry_code } : {}),
    })
    .select("id, seller_id, status")
    .single<{ id: string; seller_id: string; status: string }>();

  if (error || !auction) {
    if (error?.message === "SELLING_BLOCKED") {
      return { ok: false, error: "Your account can't list cars right now. Contact Biddr if you think this is a mistake." };
    }
    if (error?.code === "23505") {
      return { ok: false, errors: { vin: "This car is already listed or waiting for review." } };
    }
    console.error("sell: auction insert failed", error);
    return { ok: false, error: "We couldn't save your listing. Check your connection and try again." };
  }

  // Only after the seller's own insert succeeded, and only for that row.
  if (auction.seller_id !== user.id || auction.status !== "draft") {
    return { ok: false, error: "We couldn't save your listing. Try again." };
  }

  const admin = getAdminSupabase();
  const { error: privateError } = await admin.from("auction_private").insert({
    auction_id: auction.id,
    requested_reserve: v.reserve,
    dealer_inspection_provided: v.dealer !== null,
    dealer_name: v.dealer?.name ?? null,
    dealer_city: v.dealer?.city ?? null,
    dealer_country: v.dealer?.country ?? null,
    dealer_inspection_date: v.dealer?.date ?? null,
    dealer_inspection_mileage_km: v.dealer?.mileageKm ?? null,
    dealer_report_paths: v.dealer?.reportPaths ?? [],
    inspection_review_status: v.dealer ? "pending" : null,
    history_report_provided: history !== null,
    history_report_paths: history?.paths ?? [],
    history_report_link: history?.link ?? null,
    history_report_share_allowed: history?.shareAllowed ?? false,
    history_review_status: history ? "pending" : null,
  });

  // has_reserve and make_other are server-owned (not in the seller's column grant).
  const { error: reserveError } = privateError
    ? { error: null }
    : await admin
        .from("auctions")
        .update({ has_reserve: v.reserve !== null, make_other: v.makeOther })
        .eq("id", auction.id)
        .eq("seller_id", user.id)
        .eq("status", "draft");

  if (privateError || reserveError) {
    console.error("sell: private data failed", privateError ?? reserveError);
    // Roll back so the VIN isn't blocked and the seller can simply submit again.
    await admin.from("auctions").delete().eq("id", auction.id).eq("seller_id", user.id).eq("status", "draft");
    return { ok: false, error: "We couldn't save your listing. Check your connection and try again." };
  }

  // The seller accepted the Terms and Conditions (sections 5.2 and 5.6) for this listing.
  const { error: acceptError } = await supabase.rpc("accept_legal", { p_docs: ["terms"], p_context: "sell", p_auction: auction.id });
  if (acceptError) {
    console.error("sell: recording the acceptance failed", acceptError);
    await admin.from("auctions").delete().eq("id", auction.id).eq("seller_id", user.id).eq("status", "draft");
    return { ok: false, error: "We couldn't save your listing. Check your connection and try again." };
  }

  // The fake-listing checks' record (the seller adds documents and photos next).
  await admin.from("listing_verifications").upsert({ auction_id: auction.id, seller_id: user.id }, { onConflict: "auction_id", ignoreDuplicates: true });

  // A make that isn't in lib/data/car-makes.ts: tell the admins, who may add it later.
  if (v.makeOther) await notifyMakeSuggested(admin, auction.id, user.id, v.make);

  revalidatePath("/account/listings");
  return { ok: true, id: auction.id };
}

async function notifyMakeSuggested(admin: ReturnType<typeof getAdminSupabase>, auctionId: string, sellerId: string, make: string) {
  const { data: admins } = await admin.from("profiles").select("id").eq("role", "admin").returns<{ id: string }[]>();
  const rows = (admins ?? [])
    .filter((a) => a.id !== sellerId)
    .map((a) => ({ user_id: a.id, type: "make_suggested", auction_id: auctionId, actor_id: sellerId, data: { make } }));
  if (!rows.length) return;
  const { error } = await admin.from("notifications").insert(rows);
  // The listing is saved either way; admins still see the suggestion on the listing.
  if (error) console.error("sell: make suggestion notification failed", error);
}
