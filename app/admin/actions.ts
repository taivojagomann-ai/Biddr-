"use server";
import { loadVerification, schedulingBlockers } from "@/lib/listing-checks/run";
import { findMake } from "@/lib/data/car-makes";
import { revalidatePath } from "next/cache";
import type { z } from "@/lib/zod";
import { logAdminAction, requireAdmin, type AdminContext } from "@/lib/admin";
import {
  DB_ERROR_MESSAGES,
  INSPECTION_BUCKET,
  MAX_AUCTION_MS,
  adminDetailsSchema,
  commentDeleteSchema,
  extendSchema,
  auctionNoticeSchema,
  fieldErrorsOf,
  acceptReportSchema,
  approveSchema,
  declineWithdrawalSchema,
  rejectReportSchema,
  listingSchema,
  photoActionSchema,
  pricingSchema,
  rejectSchema,
  reportSchema,
  scheduleSchema,
  auctionIdSchema,
  premiumSeatSchema,
  premiumRefundSchema,
  premiumScanSchema,
  postAuctionCloseSchema,
  premiumSettingsSchema,
  type AdminResult,
} from "@/lib/admin-schemas";
import { formatDateTime, fromZonedInputs } from "@/lib/zoned-time";
import { acceptHistorySchema, rejectHistorySchema } from "@/lib/history-report";
import { isFeeBlocked, openCase } from "@/lib/cancellation";
import { releaseAuctionHolds } from "@/lib/holds";
import { noticeAuctionParties } from "@/lib/notices";
import { detailsColumns } from "@/lib/listing-details";
import { PHOTO_BUCKET, publicBucketPrefix } from "@/lib/sell";
import type { Auction, AuctionStatus, GalleryUrls } from "@/lib/types";
import { notifyFreedSeats, paidSeatOf, refundSeat, scanSeatPayments, refundSeatOnWithdrawal, seatSettings } from "@/lib/premium-seat";

// -----------------------------------------------------------------------------
// Helpers (not exported: a "use server" file may only export async actions)
// -----------------------------------------------------------------------------
const NOT_ALLOWED: AdminResult = { ok: false, error: "You don't have access to do this. Sign in as an admin." };
const STALE: AdminResult = {
  ok: false,
  error: "This auction changed while you were looking at it. Reload the page and try again.",
};
const FAILED_MSG = "That didn't save. Check your connection and try again.";
const NOT_FOUND: AdminResult = { ok: false, error: "This auction no longer exists." };

type Guarded<T> = { ctx: AdminContext; data: T } | { result: AdminResult };

/** requireAdmin() first, then validate. Nothing touches the database before both pass. */
async function guard<S extends z.ZodTypeAny>(schema: S, input: unknown): Promise<Guarded<z.output<S>>> {
  const ctx = await requireAdmin();
  if (!ctx) return { result: NOT_ALLOWED };
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const fieldErrors = fieldErrorsOf(parsed.error);
    return { result: { ok: false, error: Object.values(fieldErrors)[0] ?? "Check the form.", fieldErrors } };
  }
  return { ctx, data: parsed.data };
}

function dbMessage(error: { message?: string; code?: string } | null): string {
  if (!error) return FAILED_MSG;
  const known = error.message ? DB_ERROR_MESSAGES[error.message] : undefined;
  if (known) return known;
  if (error.code === "23514") {
    return "The database refused this change because it breaks a rule for this auction, for example the schedule. Check the values and try again.";
  }
  console.error("admin db error", error);
  return FAILED_MSG;
}

type AuctionRow = Pick<
  Auction,
  | "id" | "status" | "seller_id" | "seller_type" | "title" | "condition_type" | "starts_at" | "ends_at" | "starting_bid"
  | "min_bid_increment" | "gallery_urls" | "before_photos_urls" | "inspection_partner_name"
  | "inspection_report_url" | "bid_count"
>;

async function loadAuction(ctx: AdminContext, auctionId: string): Promise<AuctionRow | null> {
  const { data } = await ctx.db
    .from("auctions")
    .select(
      "id,status,seller_id,seller_type,title,condition_type,starts_at,ends_at,starting_bid,min_bid_increment,gallery_urls,before_photos_urls,inspection_partner_name,inspection_report_url,bid_count",
    )
    .eq("id", auctionId)
    .maybeSingle<AuctionRow>();
  return data ?? null;
}

function refresh(auctionId: string) {
  revalidatePath("/admin");
  revalidatePath(`/admin/auctions/${auctionId}`);
  revalidatePath(`/auctions/${auctionId}`);
  revalidatePath("/account/listings");
  revalidatePath("/");
}

/** Conditional status change: only succeeds if the row still has one of the expected statuses. */
async function changeStatus(
  ctx: AdminContext,
  auctionId: string,
  from: AuctionStatus[],
  to: AuctionStatus,
): Promise<"ok" | "stale" | { error: string }> {
  const { data, error } = await ctx.db
    .from("auctions")
    .update({ status: to })
    .eq("id", auctionId)
    .in("status", from)
    .select("id");
  if (error) return { error: dbMessage(error) };
  return data && data.length > 0 ? "ok" : "stale";
}

// -----------------------------------------------------------------------------
// Listing
// -----------------------------------------------------------------------------
export async function updateListing(input: unknown): Promise<AdminResult> {
  const g = await guard(listingSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  const auction = await loadAuction(ctx, v.auctionId);
  if (!auction) return NOT_FOUND;
  if (auction.condition_type === "restored_accident" && !v.damageSummary) {
    return { ok: false, error: "Accident-repaired cars need a damage and repair summary.", fieldErrors: { damageSummary: "Accident-repaired cars need a damage and repair summary." } };
  }

  // A make from the list, written the way the list writes it ("skoda" → "Škoda"); otherwise
  // the admin kept the seller's own make, which stays marked as a suggestion.
  const knownMake = findMake(v.make);
  const changes = {
    title: v.title,
    make: knownMake ?? v.make,
    make_other: knownMake === null,
    model: v.model,
    variant: v.variant,
    engine: v.engine,
    transmission: v.transmission,
    drivetrain: v.drivetrain,
    exterior_color: v.exteriorColor,
    mileage_km: v.mileageKm,
    location_city: v.city,
    location_country: v.country,
    damage_history_summary: v.damageSummary,
    video_url: v.videoUrl,
    repair_video_url: v.repairVideoUrl,
    body_style: v.bodyStyle,
    interior_color: v.interiorColor,
    owner_count: v.ownerCount,
    seller_type: v.sellerType,
    dealer_name: v.sellerType === "dealer" ? v.dealerName : null,
    dealer_registry_code: v.sellerType === "dealer" ? v.dealerRegistryCode : null,
    registration_country: v.registrationCountry,
    is_registered: v.isRegistered,
  };
  const { error } = await ctx.db.from("auctions").update(changes).eq("id", v.auctionId);
  if (error) return { ok: false, error: dbMessage(error) };

  await logAdminAction(ctx, v.auctionId, "listing.update", { changes });
  refresh(v.auctionId);
  return { ok: true, message: "Listing details saved." };
}

// -----------------------------------------------------------------------------
// Details lists
// -----------------------------------------------------------------------------
export async function updateDetails(input: unknown): Promise<AdminResult> {
  const g = await guard(auctionIdSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;

  const details = adminDetailsSchema.safeParse(input);
  if (!details.success) {
    const fieldErrors = fieldErrorsOf(details.error);
    return { ok: false, error: Object.values(fieldErrors)[0] ?? "Check the form.", fieldErrors };
  }

  const changes = detailsColumns(details.data);
  const { data, error } = await ctx.db.from("auctions").update(changes).eq("id", v.auctionId).select("id");
  if (error) return { ok: false, error: dbMessage(error) };
  if (!data?.length) return NOT_FOUND;

  await logAdminAction(ctx, v.auctionId, "details.update", {
    highlights: changes.highlights.length,
    equipment: changes.equipment.length,
    modifications: changes.no_modifications ? "none" : changes.modifications.length,
    known_flaws: changes.no_known_flaws ? "none" : changes.known_flaws.length,
    service_history: changes.service_history.length,
    items_included: changes.items_included.length,
    seller_notes: changes.seller_notes ? changes.seller_notes.length : 0,
  });
  refresh(v.auctionId);
  return { ok: true, message: "Details saved." };
}

// -----------------------------------------------------------------------------
// Photos
// -----------------------------------------------------------------------------
function photoPath(url: string): string | null {
  const prefix = publicBucketPrefix(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  return url.startsWith(prefix) ? url.slice(prefix.length) : null;
}

export async function removePhoto(input: unknown): Promise<AdminResult> {
  const g = await guard(photoActionSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  const auction = await loadAuction(ctx, v.auctionId);
  if (!auction) return NOT_FOUND;

  const gallery: GalleryUrls = { ...auction.gallery_urls };
  let before = [...auction.before_photos_urls];
  if (v.section === "before") {
    if (!before.includes(v.url)) return STALE;
    before = before.filter((u) => u !== v.url);
  } else {
    const list = gallery[v.section] ?? [];
    if (!list.includes(v.url)) return STALE;
    gallery[v.section] = list.filter((u) => u !== v.url);
  }

  const { error } = await ctx.db
    .from("auctions")
    .update({ gallery_urls: gallery, before_photos_urls: before })
    .eq("id", v.auctionId);
  if (error) return { ok: false, error: dbMessage(error) };

  // Also delete the file, so a removed photo (e.g. one showing a plate) stops being public.
  const path = photoPath(v.url);
  if (path) {
    const { error: storageError } = await ctx.db.storage.from(PHOTO_BUCKET).remove([path]);
    if (storageError) console.error("photo delete failed", storageError);
  }

  await logAdminAction(ctx, v.auctionId, "photo.remove", { section: v.section, url: v.url });
  refresh(v.auctionId);
  return { ok: true, message: "Photo removed." };
}

export async function makeCover(input: unknown): Promise<AdminResult> {
  const g = await guard(photoActionSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  if (v.section !== "exterior") return { ok: false, error: "Only exterior photos can be the cover." };
  const auction = await loadAuction(ctx, v.auctionId);
  if (!auction) return NOT_FOUND;

  const exterior = auction.gallery_urls.exterior ?? [];
  if (!exterior.includes(v.url)) return STALE;
  const gallery: GalleryUrls = { ...auction.gallery_urls, exterior: [v.url, ...exterior.filter((u) => u !== v.url)] };

  const { error } = await ctx.db.from("auctions").update({ gallery_urls: gallery }).eq("id", v.auctionId);
  if (error) return { ok: false, error: dbMessage(error) };

  await logAdminAction(ctx, v.auctionId, "photo.cover", { url: v.url });
  refresh(v.auctionId);
  return { ok: true, message: "Cover photo changed." };
}

// -----------------------------------------------------------------------------
// Inspection
// -----------------------------------------------------------------------------
// Only before an auction goes live: the badge must not change under bidders.
const REVIEWABLE: readonly AuctionStatus[] = ["draft", "upcoming"];

/** How long the seller has to choose after a rejected report. */
const SELLER_DECISION_DAYS = 30;

type DealerReportRow = {
  inspection_review_status: string | null;
  seller_decision_required: boolean;
  dealer_inspection_provided: boolean | null;
  dealer_name: string | null;
  dealer_city: string | null;
  dealer_inspection_date: string | null;
  dealer_report_paths: string[] | null;
};

async function loadDealerReport(ctx: AdminContext, auctionId: string): Promise<DealerReportRow | null> {
  const { data } = await ctx.db
    .from("auction_private")
    .select(
      "inspection_review_status, seller_decision_required, dealer_inspection_provided, dealer_name, dealer_city, dealer_inspection_date, dealer_report_paths",
    )
    .eq("auction_id", auctionId)
    .maybeSingle<DealerReportRow>();
  return data;
}

export async function acceptInspectionReport(input: unknown): Promise<AdminResult> {
  const g = await guard(acceptReportSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  const a = await loadAuction(ctx, v.auctionId);
  if (!a) return NOT_FOUND;
  if (!REVIEWABLE.includes(a.status)) return { ok: false, error: "Reports can only be reviewed before the auction goes live." };
  const report = await loadDealerReport(ctx, v.auctionId);
  if (!report?.dealer_inspection_provided || !report.dealer_name || !report.dealer_inspection_date) {
    return { ok: false, error: "The seller didn't provide a dealer inspection report." };
  }
  if (report.seller_decision_required || report.inspection_review_status === "rejected") {
    return { ok: false, error: "This report was rejected. Wait for the seller's new report." };
  }

  if (v.inspectedBySeller) {
    const { data: seller } = await ctx.db.from("auctions").select("seller_type").eq("id", v.auctionId).maybeSingle<{ seller_type: string }>();
    if (seller?.seller_type !== "dealer") {
      return { ok: false, error: "Only a dealer seller can inspect their own car. Untick “Inspected by the selling dealer”.", fieldErrors: { inspectedBySeller: "The seller isn't a dealer." } };
    }
  }

  const { error: privError } = await ctx.db
    .from("auction_private")
    .update({
      inspection_review_status: "accepted",
      inspection_review_note: null,
      inspected_by_seller: v.inspectedBySeller,
      inspection_reviewed_by: ctx.adminId,
      inspection_reviewed_at: new Date().toISOString(),
    })
    .eq("auction_id", v.auctionId);
  if (privError) return { ok: false, error: dbMessage(privError) };

  const publicFields = {
    inspection_type: "authorised_dealer",
    inspected_by_seller: v.inspectedBySeller,
    inspection_partner_name: [report.dealer_name, report.dealer_city].filter(Boolean).join(", "),
    inspection_date: report.dealer_inspection_date,
    inspection_highlights: v.highlights,
  };
  const { data, error } = await ctx.db.from("auctions").update(publicFields).eq("id", v.auctionId).select("id");
  if (error) return { ok: false, error: dbMessage(error) };
  if (!data?.length) return NOT_FOUND;

  // The checklist is saved with the decision, in the audit log.
  await logAdminAction(ctx, v.auctionId, "inspection.accept", { checks: v.checks, ...publicFields });
  refresh(v.auctionId);
  return { ok: true, message: "Report accepted. The listing shows the Dealer inspected badge." };
}

export async function rejectInspectionReport(input: unknown): Promise<AdminResult> {
  const g = await guard(rejectReportSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  const a = await loadAuction(ctx, v.auctionId);
  if (!a) return NOT_FOUND;
  if (!REVIEWABLE.includes(a.status)) return { ok: false, error: "Reports can only be reviewed before the auction goes live." };
  const report = await loadDealerReport(ctx, v.auctionId);
  if (!report?.dealer_inspection_provided) return { ok: false, error: "The seller didn't provide a dealer inspection report." };
  // The seller decides what happens next, which only works before approval.
  if (a.status !== "draft") {
    return { ok: false, error: "Move the listing back to review before rejecting its report, so the seller can choose what happens next." };
  }
  if (report.inspection_review_status === "rejected") return { ok: false, error: "This report has already been rejected." };

  const deadline = new Date(Date.now() + SELLER_DECISION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const { error: privError } = await ctx.db
    .from("auction_private")
    .update({
      inspection_review_status: "rejected",
      inspection_review_note: v.reason,
      inspection_reviewed_by: ctx.adminId,
      inspection_reviewed_at: new Date().toISOString(),
      // Now the seller chooses: a new report, or list without an inspection (or withdraw).
      seller_decision_required: true,
      seller_decision_deadline: deadline,
      seller_decision: null,
      seller_decision_at: null,
      inspected_by_seller: false,
    })
    .eq("auction_id", v.auctionId);
  if (privError) return { ok: false, error: dbMessage(privError) };

  // Nothing about the report stays public.
  const { data, error } = await ctx.db
    .from("auctions")
    .update({
      inspection_type: null,
      inspected_by_seller: false,
      inspection_partner_name: null,
      inspection_date: null,
      inspection_highlights: [],
      inspection_report_url: null,
    })
    .eq("id", v.auctionId)
    .select("id");
  if (error) return { ok: false, error: dbMessage(error) };
  if (!data?.length) return NOT_FOUND;

  const { error: notifyError } = await ctx.db
    .from("notifications")
    .insert({ user_id: a.seller_id, type: "inspection_rejected", auction_id: v.auctionId, data: { reason: v.reason, deadline } });
  if (notifyError) console.error("inspection_rejected notification failed", notifyError);

  await logAdminAction(ctx, v.auctionId, "inspection.reject", { reason: v.reason, seller_decision_deadline: deadline });
  refresh(v.auctionId);
  return {
    ok: true,
    message: `Report rejected. The seller has ${SELLER_DECISION_DAYS} days to upload a new report or list without an inspection.`,
  };
}

// -----------------------------------------------------------------------------
// Vehicle history report (carVertical, 0020)
// -----------------------------------------------------------------------------
type HistoryReportRow = {
  history_report_provided: boolean | null;
  history_report_link: string | null;
  history_report_share_allowed: boolean;
  history_review_status: string | null;
};

async function loadHistoryReport(ctx: AdminContext, auctionId: string): Promise<HistoryReportRow | null> {
  const { data } = await ctx.db
    .from("auction_private")
    .select("history_report_provided, history_report_link, history_report_share_allowed, history_review_status")
    .eq("auction_id", auctionId)
    .maybeSingle<HistoryReportRow>();
  return data;
}

export async function acceptHistoryReport(input: unknown): Promise<AdminResult> {
  const g = await guard(acceptHistorySchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  const a = await loadAuction(ctx, v.auctionId);
  if (!a) return NOT_FOUND;
  if (!REVIEWABLE.includes(a.status)) return { ok: false, error: "Reports can only be reviewed before the auction goes live." };
  const report = await loadHistoryReport(ctx, v.auctionId);
  if (!report?.history_report_provided) return { ok: false, error: "The seller didn't provide a vehicle history report." };
  if (report.history_review_status === "rejected") {
    return { ok: false, error: "This report was rejected. Wait for the seller's new report." };
  }

  const { error: privError } = await ctx.db
    .from("auction_private")
    .update({
      history_review_status: "accepted",
      history_review_note: null,
      history_reviewed_by: ctx.adminId,
      history_reviewed_at: new Date().toISOString(),
    })
    .eq("auction_id", v.auctionId);
  if (privError) return { ok: false, error: dbMessage(privError) };

  // The link is public only when the seller allowed sharing.
  const publicFields = {
    history_report_verified: true,
    history_summary: v.summary,
    history_report_public_link: report.history_report_share_allowed && report.history_report_link ? report.history_report_link : null,
  };
  const { data, error } = await ctx.db.from("auctions").update(publicFields).eq("id", v.auctionId).select("id");
  if (error) return { ok: false, error: dbMessage(error) };
  if (!data?.length) return NOT_FOUND;

  await logAdminAction(ctx, v.auctionId, "history_report.accept", { checks: v.checks, ...publicFields });
  refresh(v.auctionId);
  return {
    ok: true,
    message: publicFields.history_report_public_link
      ? "Report accepted. The listing shows the History report badge, your summary and the link to the report."
      : "Report accepted. The listing shows the History report badge and your summary.",
  };
}

export async function rejectHistoryReport(input: unknown): Promise<AdminResult> {
  const g = await guard(rejectHistorySchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  const a = await loadAuction(ctx, v.auctionId);
  if (!a) return NOT_FOUND;
  // The seller can fix it only while the listing is in review.
  if (a.status !== "draft") {
    return { ok: false, error: "Move the listing back to review before rejecting its history report, so the seller can respond." };
  }
  const report = await loadHistoryReport(ctx, v.auctionId);
  if (!report?.history_report_provided) return { ok: false, error: "The seller didn't provide a vehicle history report." };
  if (report.history_review_status === "rejected") return { ok: false, error: "This report has already been rejected." };

  const { error: privError } = await ctx.db
    .from("auction_private")
    .update({
      history_review_status: "rejected",
      history_review_note: v.reason,
      history_reviewed_by: ctx.adminId,
      history_reviewed_at: new Date().toISOString(),
    })
    .eq("auction_id", v.auctionId);
  if (privError) return { ok: false, error: dbMessage(privError) };

  // Nothing about the report stays public.
  const { data, error } = await ctx.db
    .from("auctions")
    .update({ history_report_verified: false, history_summary: [], history_report_public_link: null })
    .eq("id", v.auctionId)
    .select("id");
  if (error) return { ok: false, error: dbMessage(error) };
  if (!data?.length) return NOT_FOUND;

  const { error: notifyError } = await ctx.db
    .from("notifications")
    .insert({ user_id: a.seller_id, type: "history_report_rejected", auction_id: v.auctionId, data: { reason: v.reason } });
  if (notifyError) console.error("history_report_rejected notification failed", notifyError);

  await logAdminAction(ctx, v.auctionId, "history_report.reject", { reason: v.reason });
  refresh(v.auctionId);
  return { ok: true, message: "Report rejected. The seller was told why and can upload another report or correct the description." };
}

export async function saveInspectionReport(input: unknown): Promise<AdminResult> {
  const g = await guard(reportSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  const [folder, file] = v.path.split("/");
  if (folder !== v.auctionId || !file) return { ok: false, error: "That file belongs to another auction. Upload it again." };

  // Make sure the upload really landed before pointing the listing at it.
  const { data: found, error: listError } = await ctx.db.storage.from(INSPECTION_BUCKET).list(folder, { search: file, limit: 1 });
  if (listError || !found?.some((o) => o.name === file)) {
    return { ok: false, error: "We couldn't find the uploaded PDF. Upload it again." };
  }

  const { data: review } = await ctx.db
    .from("auction_private")
    .select("inspection_review_status")
    .eq("auction_id", v.auctionId)
    .maybeSingle<{ inspection_review_status: string | null }>();
  if (review?.inspection_review_status !== "accepted") {
    return { ok: false, error: "Accept the dealer report before publishing a copy." };
  }

  const url = ctx.db.storage.from(INSPECTION_BUCKET).getPublicUrl(v.path).data.publicUrl;
  const { data, error } = await ctx.db
    .from("auctions")
    .update({ inspection_report_url: url })
    .eq("id", v.auctionId)
    .select("id");
  if (error) return { ok: false, error: dbMessage(error) };
  if (!data?.length) return NOT_FOUND;

  await logAdminAction(ctx, v.auctionId, "inspection.public_copy", { url });
  refresh(v.auctionId);
  return { ok: true, message: "Redacted copy published. Buyers can download it from the listing." };
}

// -----------------------------------------------------------------------------
// Pricing and schedule
// -----------------------------------------------------------------------------
export async function savePricing(input: unknown): Promise<AdminResult> {
  const g = await guard(pricingSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  const auction = await loadAuction(ctx, v.auctionId);
  if (!auction) return NOT_FOUND;

  const editable = auction.status === "draft" || auction.status === "upcoming";
  const bidTermsChanged = v.startingBid !== auction.starting_bid || v.minIncrement !== auction.min_bid_increment;
  if (!editable && bidTermsChanged) {
    return { ok: false, error: "Bidding has opened, so the starting bid and increment can't change. You can still lower or remove the reserve." };
  }

  // Reserve first: the function locks the row and enforces the live-auction rules.
  const { error: reserveError } = await ctx.db.rpc("admin_set_reserve", { p_auction_id: v.auctionId, p_reserve: v.reserve });
  if (reserveError) return { ok: false, error: dbMessage(reserveError), fieldErrors: { reserve: dbMessage(reserveError) } };

  if (editable && bidTermsChanged) {
    const { data, error } = await ctx.db
      .from("auctions")
      .update({ starting_bid: v.startingBid, min_bid_increment: v.minIncrement })
      .eq("id", v.auctionId)
      .in("status", ["draft", "upcoming"])
      .select("id");
    if (error) return { ok: false, error: dbMessage(error) };
    if (!data?.length) return STALE;
  }

  await logAdminAction(ctx, v.auctionId, "pricing.update", {
    starting_bid: v.startingBid,
    min_bid_increment: v.minIncrement,
    reserve: v.reserve,
  });
  refresh(v.auctionId);
  return { ok: true, message: v.reserve === null ? "Pricing saved, with no reserve." : "Pricing and reserve saved." };
}

export async function saveSchedule(input: unknown): Promise<AdminResult> {
  const g = await guard(scheduleSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  const auction = await loadAuction(ctx, v.auctionId);
  if (!auction) return NOT_FOUND;
  if (auction.status !== "draft" && auction.status !== "upcoming") {
    return { ok: false, error: "Use Extend end time to change a live auction." };
  }

  const { error } = await ctx.db.rpc("admin_set_schedule", {
    p_auction_id: v.auctionId,
    p_starts_at: v.startsAt,
    p_ends_at: v.endsAt,
  });
  if (error) return { ok: false, error: dbMessage(error) };

  await logAdminAction(ctx, v.auctionId, "schedule.update", { starts_at: v.startsAt, ends_at: v.endsAt });
  refresh(v.auctionId);
  return { ok: true, message: `Schedule saved: ${formatDateTime(v.startsAt, v.tz)} to ${formatDateTime(v.endsAt, v.tz)}.` };
}

export async function extendAuction(input: unknown): Promise<AdminResult> {
  const g = await guard(extendSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  const auction = await loadAuction(ctx, v.auctionId);
  if (!auction) return NOT_FOUND;
  if (auction.status !== "live" || !auction.ends_at || !auction.starts_at) {
    return { ok: false, error: "Only live auctions can be extended." };
  }

  const current = Date.parse(auction.ends_at);
  const newEnd =
    v.mode === "1h"
      ? new Date(current + 60 * 60 * 1000).toISOString()
      : v.mode === "1d"
        ? new Date(current + 24 * 60 * 60 * 1000).toISOString()
        : fromZonedInputs(v.date ?? "", v.time ?? "", v.tz);
  if (!newEnd) return { ok: false, error: "Enter a valid new end date and time." };

  const { error } = await ctx.db.rpc("admin_set_schedule", {
    p_auction_id: v.auctionId,
    p_starts_at: auction.starts_at,
    p_ends_at: newEnd,
  });
  if (error) return { ok: false, error: dbMessage(error) };

  await logAdminAction(ctx, v.auctionId, "schedule.extend", {
    from: auction.ends_at,
    to: newEnd,
    mode: v.mode,
    category: v.category,
    note: v.note || null,
  });
  await noticeAuctionParties(ctx.db, v.auctionId, {
    kind: "auction_extended",
    category: v.category,
    note: v.note || undefined,
    ends_at: newEnd,
  });
  refresh(v.auctionId);
  const longRun = Date.parse(newEnd) - Date.parse(auction.starts_at) > MAX_AUCTION_MS;
  return {
    ok: true,
    message: `The auction now ends ${formatDateTime(newEnd, v.tz)}.${
      longRun ? " It now runs longer than 7 days, so some card holds may expire before it closes." : ""
    }`,
  };
}

export async function pauseAuction(input: unknown): Promise<AdminResult> {
  const g = await guard(auctionNoticeSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  const { error } = await ctx.db.rpc("admin_pause_auction", { p_auction: v.auctionId, p_category: v.category });
  if (error) {
    if (error.message === "AUCTION_NOT_LIVE") return { ok: false, error: "Only live auctions can be paused." };
    if (error.message === "ALREADY_PAUSED") return { ok: false, error: "This auction is already paused." };
    return { ok: false, error: dbMessage(error) };
  }
  await logAdminAction(ctx, v.auctionId, "auction.pause", { category: v.category, note: v.note || null });
  await noticeAuctionParties(ctx.db, v.auctionId, { kind: "auction_paused", category: v.category, note: v.note || undefined });
  refresh(v.auctionId);
  return { ok: true, message: "Auction paused. No bids are accepted until you resume it; the end time moves forward by the length of the pause." };
}

export async function resumeAuction(input: unknown): Promise<AdminResult> {
  const g = await guard(auctionIdSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  const { data, error } = await ctx.db.rpc("admin_resume_auction", { p_auction: v.auctionId });
  if (error) {
    if (error.message === "NOT_PAUSED") return { ok: false, error: "This auction isn't paused." };
    return { ok: false, error: dbMessage(error) };
  }
  const endsAt = (data as { ends_at?: string } | null)?.ends_at;
  await logAdminAction(ctx, v.auctionId, "auction.resume", { ends_at: endsAt ?? null });
  await noticeAuctionParties(ctx.db, v.auctionId, { kind: "auction_resumed", ends_at: endsAt });
  refresh(v.auctionId);
  return { ok: true, message: "Auction resumed. Bidding is open again." };
}

// -----------------------------------------------------------------------------
// Status changes
// -----------------------------------------------------------------------------
export async function approveAuction(input: unknown): Promise<AdminResult> {
  const g = await guard(approveSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  const a = await loadAuction(ctx, v.auctionId);
  if (!a) return NOT_FOUND;
  if (a.status !== "draft") return STALE;

  const missing: string[] = [];
  if (!a.starts_at || !a.ends_at) missing.push("save a start and end time");
  else if (Date.parse(a.ends_at) <= Date.now()) missing.push("move the end time into the future");
  else if (Date.parse(a.ends_at) - Date.parse(a.starts_at) > MAX_AUCTION_MS) missing.push("shorten the auction to 7 days or less");
  if (!a.gallery_urls.exterior?.length) missing.push("keep at least one exterior photo for the cover");
  const { data: decision } = await ctx.db
    .from("auction_private")
    .select("seller_decision_required")
    .eq("auction_id", v.auctionId)
    .maybeSingle<{ seller_decision_required: boolean }>();
  if (decision?.seller_decision_required) missing.push("wait for the seller to choose: new report or list without an inspection");
  // Fake-listing checks (DECISIONS.md point 16): the seller's identity, and green checks or an override.
  const [verification, { data: identity }] = await Promise.all([
    loadVerification(ctx.db, v.auctionId),
    ctx.db.from("profiles").select("identity_status").eq("id", a.seller_id).maybeSingle<{ identity_status: string }>(),
  ]);
  missing.push(...schedulingBlockers(verification, identity?.identity_status === "verified"));
  // Business listings (DECISIONS.md point 20): the seller's business profile must be checked first.
  if (a.seller_type === "dealer") {
    const { data: business } = await ctx.db.from("business_profiles").select("status").eq("user_id", a.seller_id).maybeSingle<{ status: string }>();
    if (business?.status !== "checked") missing.push("check the seller's business profile (Users → Business profiles)");
  }
  if (await isFeeBlocked(ctx.db, a.seller_id)) missing.push("wait for the seller to pay the overdue cancellation fee (Cancellations)");
  if (missing.length) return { ok: false, error: `Before approving, ${missing.join(", and ")}.` };

  const changed = await changeStatus(ctx, v.auctionId, ["draft"], "upcoming");
  if (changed === "stale") return STALE;
  if (changed !== "ok") return { ok: false, error: changed.error };

  await logAdminAction(ctx, v.auctionId, "status.approve", { starts_at: a.starts_at, ends_at: a.ends_at });
  refresh(v.auctionId);
  const startsNow = a.starts_at !== null && Date.parse(a.starts_at) <= Date.now();
  return {
    ok: true,
    message: startsNow
      ? "Approved. Bidding opens within a minute."
      : `Approved. Bidding opens ${formatDateTime(a.starts_at, v.tz ?? "UTC")}.`,
  };
}

export async function rejectAuction(input: unknown): Promise<AdminResult> {
  const g = await guard(rejectSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  const a = await loadAuction(ctx, v.auctionId);
  if (!a) return NOT_FOUND;
  if (a.status !== "draft") return STALE;

  // A listing rejected for suspected fraud, or whose fake-listing check ended red and wasn't
  // overridden, is kept for 12 months, also if the seller closes the account.
  const { data: check } = await ctx.db
    .from("listing_verifications")
    .select("outcome, override_outcome")
    .eq("auction_id", v.auctionId)
    .maybeSingle<{ outcome: string | null; override_outcome: string | null }>();
  const failedCheck = (check?.override_outcome ?? check?.outcome) === "red";
  const { error: reasonError } = await ctx.db.from("auction_private").upsert(
    {
      auction_id: v.auctionId,
      rejection_reason: v.reason,
      rejection_category: v.fraud || failedCheck ? "fraud_suspected" : "standard",
      rejected_at: new Date().toISOString(),
    },
    { onConflict: "auction_id" },
  );
  if (reasonError) return { ok: false, error: dbMessage(reasonError) };

  const changed = await changeStatus(ctx, v.auctionId, ["draft"], "rejected");
  if (changed === "stale") return STALE;
  if (changed !== "ok") return { ok: false, error: changed.error };

  await logAdminAction(ctx, v.auctionId, "status.reject", { reason: v.reason, fraud: Boolean(v.fraud || failedCheck) });
  refresh(v.auctionId);
  return { ok: true, message: "Listing rejected. The seller sees your reason under My listings." };
}

export async function moveBackToReview(input: unknown): Promise<AdminResult> {
  const g = await guard(auctionIdSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  const changed = await changeStatus(ctx, v.auctionId, ["upcoming"], "draft");
  if (changed === "stale") return { ok: false, error: "It's no longer scheduled; bidding may have opened. Reload the page." };
  if (changed !== "ok") return { ok: false, error: changed.error };

  await logAdminAction(ctx, v.auctionId, "status.back_to_review");
  refresh(v.auctionId);
  return { ok: true, message: "Moved back to review. It won't go live until you approve it again." };
}

// -----------------------------------------------------------------------------
// Seller withdrawal requests (live auctions, 0015)
// -----------------------------------------------------------------------------
async function pendingWithdrawal(ctx: AdminContext, auctionId: string): Promise<{ reason: string | null } | null> {
  const { data } = await ctx.db
    .from("auction_private")
    .select("withdraw_reason, withdraw_request_status")
    .eq("auction_id", auctionId)
    .maybeSingle<{ withdraw_reason: string | null; withdraw_request_status: string | null }>();
  return data?.withdraw_request_status === "pending" ? { reason: data.withdraw_reason } : null;
}

/**
 * Terms 5.6: withdrawing a live auction carries the seller cancellation fee unless Biddr confirms
 * otherwise. This opens a draft case; an admin issues the invoice, or waives it with a reason, on
 * Admin → Cancellations. Nothing is sent to the seller until then.
 */
async function openFeeDraft(ctx: AdminContext, auctionId: string, how: string): Promise<string> {
  const r = await openCase(ctx.db, { auctionId, reason: "withdrawn_active", adminId: ctx.adminId, note: how });
  if (!r.ok) return r.error === "This auction already has a cancellation case." ? "" : ` The cancellation fee draft couldn't be opened: ${r.error}`;
  return ` A cancellation fee draft (${r.case.fee_eur} EUR) was opened. Issue or waive it under Cancellations.`;
}

async function notifySeller(ctx: AdminContext, sellerId: string, auctionId: string, type: string, data: Record<string, unknown> = {}) {
  const { error } = await ctx.db.from("notifications").insert({ user_id: sellerId, type, auction_id: auctionId, data });
  if (error) console.error(`${type} notification failed`, error);
}

export async function approveWithdrawalRequest(input: unknown): Promise<AdminResult> {
  const g = await guard(auctionIdSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  const a = await loadAuction(ctx, v.auctionId);
  if (!a) return NOT_FOUND;
  const request = await pendingWithdrawal(ctx, v.auctionId);
  if (!request) return { ok: false, error: "There's no pending withdrawal request. Reload the page." };
  if (a.status !== "live") return { ok: false, error: "The auction isn't live any more. Decline the request instead." };

  // Same as Withdraw: guarded on the status we just read, so it can't race the close job.
  const changed = await changeStatus(ctx, v.auctionId, ["live"], "withdrawn");
  if (changed === "stale") return STALE;
  if (changed !== "ok") return { ok: false, error: changed.error };

  const { error } = await ctx.db
    .from("auction_private")
    .update({ withdraw_request_status: "approved" })
    .eq("auction_id", v.auctionId);
  if (error) console.error("withdraw request status update failed", error);

  const holds = await releaseAuctionHolds(ctx.db, v.auctionId);
  await notifySeller(ctx, a.seller_id, v.auctionId, "withdrawal_approved");
  await noticeAuctionParties(ctx.db, v.auctionId, { kind: "auction_withdrawn", category: "seller_request" }, { skipSeller: true });
  await logAdminAction(ctx, v.auctionId, "withdraw_request.approve", { reason: request.reason, bid_count: a.bid_count, holds });
  const feeNote = await openFeeDraft(ctx, v.auctionId, "The seller asked to withdraw a live auction and Biddr approved it.");
  refresh(v.auctionId);

  const holdNote =
    holds.failed !== 0
      ? " Some card holds couldn't be released right now. The hold release job retries them; check Stripe if they stay."
      : holds.released > 0
        ? ` ${holds.released} card ${holds.released === 1 ? "hold was" : "holds were"} released.`
        : "";
  return { ok: true, message: `Request approved and auction withdrawn. No one wins the car.${holdNote}${feeNote}` };
}

export async function declineWithdrawalRequest(input: unknown): Promise<AdminResult> {
  const g = await guard(declineWithdrawalSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  const a = await loadAuction(ctx, v.auctionId);
  if (!a) return NOT_FOUND;
  const request = await pendingWithdrawal(ctx, v.auctionId);
  if (!request) return { ok: false, error: "There's no pending withdrawal request. Reload the page." };

  const { error } = await ctx.db
    .from("auction_private")
    .update({ withdraw_request_status: "declined" })
    .eq("auction_id", v.auctionId)
    .eq("withdraw_request_status", "pending");
  if (error) return { ok: false, error: dbMessage(error) };

  await notifySeller(ctx, a.seller_id, v.auctionId, "withdrawal_declined", v.note ? { note: v.note } : {});
  await logAdminAction(ctx, v.auctionId, "withdraw_request.decline", { reason: request.reason, note: v.note || null });
  refresh(v.auctionId);
  return { ok: true, message: "Request declined. The seller has been told; the auction keeps running." };
}

export async function withdrawAuction(input: unknown): Promise<AdminResult> {
  const g = await guard(auctionNoticeSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  const a = await loadAuction(ctx, v.auctionId);
  if (!a) return NOT_FOUND;
  if (a.status !== "upcoming" && a.status !== "live") return STALE;

  // Guarded on the status we just read, so it can't race the close job.
  const changed = await changeStatus(ctx, v.auctionId, [a.status], "withdrawn");
  if (changed === "stale") return STALE;
  if (changed !== "ok") return { ok: false, error: changed.error };

  const holds = await releaseAuctionHolds(ctx.db, v.auctionId);
  // Withdrawn before it went live: a paid premium seat is refunded automatically.
  await refundSeatOnWithdrawal(ctx.db, v.auctionId, a.status);
  await logAdminAction(ctx, v.auctionId, "status.withdraw", {
    from: a.status,
    bid_count: a.bid_count,
    holds,
    category: v.category,
    note: v.note || null,
  });
  await noticeAuctionParties(ctx.db, v.auctionId, { kind: "auction_withdrawn", category: v.category, note: v.note || undefined });
  const feeNote = a.status === "live" ? await openFeeDraft(ctx, v.auctionId, "An admin withdrew a live auction.") : "";
  refresh(v.auctionId);

  const holdNote =
    holds.failed !== 0
      ? " Some card holds couldn't be released right now. The hold release job retries them; check Stripe if they stay."
      : holds.released > 0
        ? ` ${holds.released} card ${holds.released === 1 ? "hold was" : "holds were"} released.`
        : "";
  return { ok: true, message: `Auction withdrawn. No one wins the car.${holdNote}${feeNote}` };
}

// -----------------------------------------------------------------------------
// Comments
// -----------------------------------------------------------------------------
export async function deleteComment(input: unknown): Promise<AdminResult> {
  const g = await guard(commentDeleteSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  const { data, error } = await ctx.db
    .from("comments")
    .delete()
    .eq("id", v.commentId)
    .eq("auction_id", v.auctionId)
    .select("id, user_id, content");
  if (error) return { ok: false, error: dbMessage(error) };
  const removed = data?.[0] as { user_id: string; content: string } | undefined;
  if (!removed) return { ok: false, error: "That comment was already deleted." };

  await logAdminAction(ctx, v.auctionId, "comment.delete", {
    comment_id: v.commentId,
    user_id: removed.user_id,
    content: removed.content.slice(0, 500),
  });
  refresh(v.auctionId);
  return { ok: true, message: "Comment deleted." };
}

// -----------------------------------------------------------------------------
// Premium seat (0035): admins set it by hand for now; always labelled "Featured".
// -----------------------------------------------------------------------------
export async function setPremiumSeat(input: unknown): Promise<AdminResult> {
  const g = await guard(premiumSeatSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  const { data: a } = await ctx.db
    .from("auctions")
    .select("id, status, ends_at, premium_seat_until, premium_seat_source")
    .eq("id", v.auctionId)
    .maybeSingle<{ id: string; status: string; ends_at: string | null; premium_seat_until: string | null; premium_seat_source: string | null }>();
  if (!a) return NOT_FOUND;
  let refunded = false;
  if (v.on) {
    if ((a.status !== "upcoming" && a.status !== "live") || !a.ends_at) {
      return { ok: false, error: "Only a scheduled or live auction can have a premium seat." };
    }
    const { error } = await ctx.db.from("auctions").update({ premium_seat_until: a.ends_at, premium_seat_source: "admin" }).eq("id", a.id);
    if (error) return { ok: false, error: dbMessage(error) };
    await logAdminAction(ctx, a.id, "premium_seat.set", { reason: v.reason, until: a.ends_at });
  } else {
    // A paid seat that an admin removes is refunded automatically.
    const paid = a.premium_seat_source === "paid" ? await paidSeatOf(ctx.db, a.id) : null;
    if (paid) {
      const r = await refundSeat(ctx.db, paid.id, { reason: v.reason, by: ctx.adminId });
      if ("error" in r) return { ok: false, error: r.error };
      refunded = true;
    }
    const { error } = await ctx.db.from("auctions").update({ premium_seat_until: null, premium_seat_source: null }).eq("id", a.id);
    if (error) return { ok: false, error: dbMessage(error) };
    await logAdminAction(ctx, a.id, "premium_seat.remove", { reason: v.reason, source: a.premium_seat_source, refunded_cents: paid?.amount_cents ?? 0 });
    if (!paid) await notifyFreedSeats(ctx.db);
  }
  refresh(a.id);
  return { ok: true, message: v.on ? "Premium seat on: the car is featured (labelled \"Featured\") until the auction ends." : refunded ? "Premium seat removed and the seller's payment refunded." : "Premium seat removed." };
}

// -----------------------------------------------------------------------------
// Premium seats (0036): settings and refunds. Everything is logged.
// -----------------------------------------------------------------------------
export async function savePremiumSettings(input: unknown): Promise<AdminResult> {
  const g = await guard(premiumSettingsSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  const before = await seatSettings(ctx.db);
  const now = new Date().toISOString();
  const { error } = await ctx.db.from("site_settings").upsert([
    { key: "premium_seat_price_eur", value: v.priceEur, updated_at: now, updated_by: ctx.adminId },
    { key: "premium_seat_limit", value: v.limit, updated_at: now, updated_by: ctx.adminId },
  ]);
  if (error) return { ok: false, error: dbMessage(error) };
  await logAdminAction(ctx, null, "premium_seat.settings", { before, after: { priceEur: v.priceEur, limit: v.limit } });
  if (v.limit > before.limit) await notifyFreedSeats(ctx.db);
  revalidatePath("/admin/premium-seats");
  return { ok: true, message: "Saved. New purchases use these settings; seats already paid for don't change." };
}

export async function refundPremiumSeat(input: unknown): Promise<AdminResult> {
  const g = await guard(premiumRefundSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  const { data: p } = await ctx.db.from("premium_seat_purchases").select("auction_id, amount_cents, status").eq("id", v.purchaseId).maybeSingle<{ auction_id: string; amount_cents: number; status: string }>();
  if (!p) return { ok: false, error: "This purchase no longer exists." };
  const r = await refundSeat(ctx.db, v.purchaseId, { reason: v.reason, by: ctx.adminId });
  if ("error" in r) return { ok: false, error: r.error };
  await logAdminAction(ctx, p.auction_id, "premium_seat.refund", { purchase_id: v.purchaseId, amount_cents: p.amount_cents, reason: v.reason });
  revalidatePath("/admin/premium-seats");
  refresh(p.auction_id);
  return { ok: true, message: "Refunded, and the seat removed. The seller gets a credit note and a refund receipt." };
}

/** Looks at Stripe's premium-seat payments for charges with neither a seat nor a refund; `fix` refunds or seats them. Logged. */
export async function checkSeatPayments(input: unknown): Promise<AdminResult> {
  const g = await guard(premiumScanSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  let rows;
  try {
    rows = await scanSeatPayments(ctx.db, { fix: v.fix });
  } catch (e) {
    console.error("premium seat scan failed", e);
    return { ok: false, error: "Couldn't read the payments from Stripe. Try again." };
  }
  const problems = rows.filter((r) => r.outcome !== "ok" && r.outcome !== "refunded_in_stripe");
  await logAdminAction(ctx, null, v.fix ? "premium_seat.scan_fix" : "premium_seat.scan", { checked: rows.length, problems: problems.map((r) => ({ payment_intent: r.paymentIntent, outcome: r.outcome })) });
  revalidatePath("/admin/premium-seats");
  if (!problems.length) return { ok: true, message: `Checked ${rows.length} premium-seat payments from the last 60 days. Every one has a seat or a refund.` };
  const list = problems.map((r) => `${r.paymentIntent} (${(r.amountCents / 100).toFixed(2)} €, ${r.outcome.replace("_", " ")})`).join("; ");
  return { ok: true, message: `${v.fix ? "Dealt with" : "Found"} ${problems.length} of ${rows.length}: ${list}.` };
}

// -----------------------------------------------------------------------------
// Post-auction sale (0039)
// -----------------------------------------------------------------------------

/** Closes an open post-auction window with a reason (logged); the seller and the bidder in turn are told. */
export async function closePostAuction(input: unknown): Promise<AdminResult> {
  const g = await guard(postAuctionCloseSchema, input);
  if ("result" in g) return g.result;
  const { ctx, data: v } = g;
  const { data: closed, error } = await ctx.db.rpc("post_auction_close", { p_auction: v.auctionId, p_reason: "admin" });
  if (error) return { ok: false, error: "The window couldn't be closed. Try again." };
  if (!closed) return STALE;
  await logAdminAction(ctx, v.auctionId, "post_auction.close", { reason: v.reason });
  refresh(v.auctionId);
  return { ok: true, message: "Closed. The seller and the bidder in turn were told." };
}
