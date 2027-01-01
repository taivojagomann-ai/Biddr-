// A tiny stand-in for the Supabase REST, Auth and Storage APIs, so the
// accessibility test can render every page with realistic data and no secrets.
// Only what the pages read is implemented; writes return empty success.
//
//   node tests/a11y/mock-supabase.mjs        (listens on MOCK_SUPABASE_PORT, default 54329)
import http from "node:http";
import zlib from "node:zlib";

const PORT = Number(process.env.MOCK_SUPABASE_PORT ?? 54329);
const BASE = `http://127.0.0.1:${PORT}`;
// JWT-shaped (the app reads the claims, e.g. "aal" for admin two-step verification).
// The mock compares it as a string; it's never verified.
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
export const ACCESS_TOKEN = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({
  sub: "00000000-0000-4000-8000-0000000000aa", aud: "authenticated", role: "authenticated",
  aal: "aal2", amr: [{ method: "totp", timestamp: 1700000000 }], exp: 4102444800,
})}.a11y-signature`;

const ME = "00000000-0000-4000-8000-0000000000aa";
const SELLER = "00000000-0000-4000-8000-0000000000bb";
const BIDDER = "00000000-0000-4000-8000-0000000000cc";
const now = Date.now();
const iso = (ms) => new Date(now + ms).toISOString();
const H = 3_600_000;
const photo = (name) => `${BASE}/storage/v1/object/public/auction-photos/${SELLER}/d/${name}.webp`;
const gallery = (p) => ({
  exterior: [1, 2, 3, 4, 5, 6].map((i) => photo(`${p}-ext-${i}`)),
  interior: [1, 2, 3, 4].map((i) => photo(`${p}-int-${i}`)),
  mechanical: [1, 2].map((i) => photo(`${p}-mech-${i}`)),
});

const base = {
  is_demo: false,
  watch_count: 0,
  variant: null, engine: "3.0 inline-6 twin-turbo, 510 hp", transmission: "8-speed automatic", drivetrain: "AWD",
  exterior_color: "Isle of Man Green", location_country: "EE", damage_history_summary: null,
  inspection_partner_name: null, inspection_report_url: null, inspection_date: null, inspection_highlights: [],
  inspection_type: null, inspected_by_seller: false,
  before_photos_urls: [], video_url: null, repair_video_url: null, has_reserve: false, reserve_met: false, current_bid: null,
  leading_bidder_id: null, bid_count: 0, min_bid_increment: 250, created_at: iso(-72 * H), updated_at: iso(-H),
  seller: { username: "baltic_m", country: "EE" },
};

const AUCTIONS = [
  {
    ...base, id: "10000000-0000-4000-8000-000000000001", seller_id: SELLER, title: "2022 BMW M3 Competition xDrive",
    make: "BMW", model: "M3", variant: "Competition xDrive", year: 2022, vin: "WBS43AY0X0FN12345", mileage_km: 18400,
    location_city: "Tallinn", condition_type: "clean", inspection_partner_name: "Demo BMW Centre, Tallinn", inspection_type: "authorised_dealer",
    inspection_report_url: `${BASE}/storage/v1/object/public/inspection-reports/r1.pdf`, inspection_date: "2026-11-02",
    inspection_highlights: ["Paint thickness measured on all panels", "Brakes at 80%", "No fault codes stored"],
    gallery_urls: gallery("m3"), video_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    starting_bid: 45000, current_bid: 52500, bid_count: 6, leading_bidder_id: BIDDER, has_reserve: true, reserve_met: true,
    watch_count: 37,
    body_style: "sedan", interior_color: "Black Merino leather", seller_type: "dealer", dealer_name: "Example Motors OÜ",
    dealer_registry_code: "12345678", registration_country: "EE", is_registered: true, owner_count: 1,
    highlights: ["One owner from new", "Carbon bucket seats", "Full BMW service history", "M Drive Professional"],
    equipment: ["Carbon bucket seats", "Harman Kardon sound", "Laser headlights", "Head-up display", "Adaptive M suspension",
      "Heated seats", "360-degree camera", "Parking assistant", "Apple CarPlay", "Keyless entry"],
    modifications: [], no_modifications: true,
    known_flaws: ["Stone chips on the bonnet", "Light kerb mark on the right rear wheel"], no_known_flaws: false,
    service_history: [
      { date: "2025-06", mileage_km: 17000, description: "Oil service and brake fluid", workshop: "BMW Tallinn" },
      { date: "2024-06", mileage_km: 9800, description: "Oil service" },
      { date: "2023-05", mileage_km: 1200, description: "Running-in check", workshop: "BMW Tallinn" },
    ],
    items_included: ["Second key", "Winter tyres on 19-inch wheels", "Service book"],
    seller_notes: "Garaged all its life. Happy to show the car in Tallinn before the auction ends.",
    starts_at: iso(-5 * 24 * H), ends_at: iso(2 * H), status: "live",
  },
  {
    ...base, id: "10000000-0000-4000-8000-000000000002", seller_id: SELLER, title: "2019 Audi RS 4 Avant",
    make: "Audi", model: "RS 4", variant: "Avant", year: 2019, vin: "WUAZZZF41KA912345", mileage_km: 61200,
    location_city: "Riga", location_country: "LV", condition_type: "restored_accident",
    damage_history_summary: "Front-left impact in 2023. Bonnet, wing and headlight replaced at a main-dealer body shop. Airbags did not deploy.",
    inspection_partner_name: "Demo Audi Centre, Riga", inspection_type: "authorised_dealer", inspection_report_url: `${BASE}/storage/v1/object/public/inspection-reports/r2.pdf`,
    inspection_highlights: ["Chassis measured within factory tolerance"], gallery_urls: gallery("rs4"),
    before_photos_urls: [photo("rs4-before-1"), photo("rs4-before-2")], starting_bid: 30000, has_reserve: false,
    video_url: "https://youtu.be/9bZkp7q19f0", repair_video_url: "https://vimeo.com/123456789",
    starts_at: iso(-2 * 24 * H), ends_at: iso(30 * H), status: "live",
    // A premium seat (0035): featured although it ends in more than 24 hours.
    premium_seat_until: iso(30 * H), premium_seat_source: "admin",
  },
  {
    ...base, id: "10000000-0000-4000-8000-000000000003", seller_id: SELLER, title: "2021 Porsche 911 Carrera S",
    make: "Porsche", model: "911", year: 2021, vin: "WP0ZZZ99ZMS212345", mileage_km: 22100, location_city: "Vilnius",
    // Restored, listed without an independent inspection (0013).
    location_country: "LT", condition_type: "restored_accident", gallery_urls: gallery("911"), starting_bid: 95000,
    damage_history_summary: "Rear-right quarter panel repaired and repainted in 2022. Airbags did not deploy.",
    before_photos_urls: [photo("911-before-1")],
    starts_at: iso(20 * H), ends_at: iso(7 * 24 * H), status: "upcoming",
  },
  {
    ...base, id: "10000000-0000-4000-8000-000000000004", seller_id: SELLER, title: "2018 Mercedes-AMG C 63 S",
    make: "Mercedes-AMG", model: "C 63 S", year: 2018, vin: "WDD2050871F512345", mileage_km: 74000,
    location_city: "Tallinn", condition_type: "clean", gallery_urls: gallery("c63"), starting_bid: 38000,
    current_bid: 44750, bid_count: 11, reserve_met: true, has_reserve: true,
    starts_at: iso(-9 * 24 * H), ends_at: iso(-2 * 24 * H), status: "sold", is_demo: true,
  },
  // Worst case for the two-up phone cards: long title, seven-figure bid, both badges.
  {
    ...base, id: "10000000-0000-4000-8000-000000000007", seller_id: SELLER,
    title: "2021 Mercedes-AMG GT Black Series Coupé with Magno Paint and Track Package",
    make: "Mercedes-AMG", model: "GT Black Series", year: 2021, vin: "WDD1903791A912345", mileage_km: 1250,
    location_city: "Kohtla-Järve", location_country: "EE", condition_type: "restored_accident",
    damage_history_summary: "Rear bumper replaced after a car park scrape.", inspection_partner_name: "Demo Mercedes-Benz Centre, Helsinki", inspection_type: "authorised_dealer",
    // A dealer seller that inspected its own car (0017).
    seller_type: "dealer", dealer_name: "Demo Mercedes-Benz Centre", inspected_by_seller: true,
    inspection_report_url: `${BASE}/storage/v1/object/public/inspection-reports/r7.pdf`, gallery_urls: gallery("gt"),
    starting_bid: 900000, current_bid: 1250000, bid_count: 31, leading_bidder_id: BIDDER, has_reserve: true, reserve_met: true,
    watch_count: 140, starts_at: iso(-6 * H), ends_at: iso(4 * 24 * H + 7 * H), status: "live", // went live 6h ago: "New"
  },
  // The signed-in test user's own listings.
  {
    ...base, id: "10000000-0000-4000-8000-000000000005", seller_id: ME, title: "2020 BMW M2 Competition", seller_type: "dealer",
    make: "BMW", model: "M2", variant: "Competition", year: 2020, vin: "WBS2U710X07E12345", mileage_km: 35500,
    location_city: "Tartu", condition_type: "restored_accident",
    damage_history_summary: "Rear bumper and boot lid replaced after a low-speed impact. Airbags did not deploy.",
    gallery_urls: gallery("m2"), before_photos_urls: [photo("m2-before-1"), photo("m2-before-2")], starting_bid: 40000,
    starts_at: null, ends_at: null, status: "draft", seller: { username: "test_admin", country: "EE" },
  },
  {
    ...base, id: "10000000-0000-4000-8000-000000000006", seller_id: ME, title: "2016 Audi RS 3 Sportback",
    make: "Audi", model: "RS 3", year: 2016, vin: "WUAZZZ8V7GA912345", mileage_km: 98000, location_city: "Tartu",
    condition_type: "clean", gallery_urls: gallery("rs3"), starting_bid: 25000, starts_at: null, ends_at: null,
    status: "rejected", seller: { username: "test_admin", country: "EE" },
  },
  // The signed-in test user's draft whose dealer report was rejected: they must choose (0016).
  {
    ...base, id: "10000000-0000-4000-8000-000000000009", seller_id: ME, title: "2019 Porsche 718 Cayman GT4",
    make: "Porsche", model: "718 Cayman", variant: "GT4", year: 2019, vin: "WP0ZZZ98ZKS800001", mileage_km: 21000,
    location_city: "Tallinn", condition_type: "clean", gallery_urls: gallery("gt4"), starting_bid: 80000,
    starts_at: null, ends_at: null, status: "draft", seller: { username: "test_admin", country: "EE" },
  },
  // The signed-in test user's live auction (they can only request a withdrawal).
  {
    ...base, id: "10000000-0000-4000-8000-000000000008", seller_id: ME, title: "2019 Alpine A110 Premiere",
    make: "Alpine", model: "A110", variant: "Premiere", year: 2019, vin: "VFADVF00000012345", mileage_km: 15800,
    location_city: "Tallinn", condition_type: "clean", gallery_urls: gallery("a110"), starting_bid: 45000,
    starts_at: iso(-3 * 24 * H), ends_at: iso(5 * 24 * H), status: "live", seller: { username: "test_admin", country: "EE" },
  },
  // Reserve not met: a sale after the auction (0039). The test user is the bidder in turn here...
  {
    ...base, id: "10000000-0000-4000-8000-00000000000a", seller_id: SELLER, title: "2021 Toyota GR Yaris Circuit Pack",
    make: "Toyota", model: "GR Yaris", variant: "Circuit Pack", year: 2021, vin: "JTNKB3BE00J012345", mileage_km: 24000,
    location_city: "Tallinn", condition_type: "clean", gallery_urls: gallery("yaris"), starting_bid: 25000,
    current_bid: 30000, bid_count: 4, leading_bidder_id: ME, has_reserve: true, reserve_met: false,
    starts_at: iso(-8 * 24 * H), ends_at: iso(-2 * 24 * H), status: "reserve_not_met",
    post_auction_until: iso(5 * 24 * H), post_auction_closed_at: null, post_auction_close_reason: null,
  },
  // ...and the seller here.
  {
    ...base, id: "10000000-0000-4000-8000-00000000000b", seller_id: ME, title: "2018 Honda Civic Type R",
    make: "Honda", model: "Civic", variant: "Type R", year: 2018, vin: "SHHFK8G70JU012345", mileage_km: 41000,
    location_city: "Tallinn", condition_type: "clean", gallery_urls: gallery("civic"), starting_bid: 20000,
    current_bid: 25000, bid_count: 3, leading_bidder_id: BIDDER, has_reserve: true, reserve_met: false,
    starts_at: iso(-7 * 24 * H), ends_at: iso(-1 * 24 * H), status: "reserve_not_met", seller: { username: "test_admin", country: "EE" },
    post_auction_until: iso(6 * 24 * H), post_auction_closed_at: null, post_auction_close_reason: null,
  },
];

// The sale after the auction (0039): turns and offers for the two cars above.
const YARIS = "10000000-0000-4000-8000-00000000000a";
const CIVIC = "10000000-0000-4000-8000-00000000000b";
const POST_AUCTION_TURNS = [
  { auction_id: YARIS, bidder_id: ME, position: 1, highest_bid: 30000, status: "active", started_at: iso(-2 * 24 * H), ended_at: null },
  { auction_id: YARIS, bidder_id: BIDDER, position: 2, highest_bid: 28000, status: "waiting", started_at: null, ended_at: null },
  { auction_id: CIVIC, bidder_id: BIDDER, position: 1, highest_bid: 25000, status: "declined", started_at: iso(-24 * H), ended_at: iso(-12 * H) },
  { auction_id: CIVIC, bidder_id: SELLER, position: 2, highest_bid: 24000, status: "active", started_at: iso(-12 * H), ended_at: null },
];
const POST_AUCTION_OFFERS = [
  { id: "50000000-0000-4000-8000-000000000001", auction_id: YARIS, bidder_id: ME, from_user_id: SELLER, to_user_id: ME, amount: 34000, status: "countered", expires_at: iso(-20 * H), created_at: iso(-44 * H), responded_at: iso(-30 * H) },
  { id: "50000000-0000-4000-8000-000000000002", auction_id: YARIS, bidder_id: ME, from_user_id: ME, to_user_id: SELLER, amount: 31000, status: "countered", expires_at: iso(-6 * H), created_at: iso(-30 * H), responded_at: iso(-10 * H) },
  { id: "50000000-0000-4000-8000-000000000003", auction_id: YARIS, bidder_id: ME, from_user_id: SELLER, to_user_id: ME, amount: 32500, status: "open", expires_at: iso(38 * H), created_at: iso(-10 * H), responded_at: null },
  { id: "50000000-0000-4000-8000-000000000004", auction_id: CIVIC, bidder_id: SELLER, from_user_id: SELLER, to_user_id: ME, amount: 24500, status: "open", expires_at: iso(40 * H), created_at: iso(-8 * H), responded_at: null },
];

const PROFILES = [
  { id: ME, username: "test_admin", country: "EE", role: "admin", is_verified_bidder: true, full_name: "Test Admin", phone: "+37251234567", created_at: iso(-400 * H) },
  { id: SELLER, username: "baltic_m", country: "EE", role: "user", is_verified_bidder: false, full_name: "Mari Maasikas", phone: "+37255555555", created_at: iso(-900 * H) },
  { id: BIDDER, username: "rs_fan", country: "LV", role: "user", is_verified_bidder: true, full_name: "Jānis Bērziņš", phone: null, created_at: iso(-300 * H) },
];

const COMMENTS = [
  { id: "20000000-0000-4000-8000-000000000001", auction_id: AUCTIONS[0].id, user_id: BIDDER, parent_id: null,
    content: "Has the gearbox been serviced?", is_seller_reply: false, created_at: iso(-30 * H), author: { username: "rs_fan", role: "user" } },
  { id: "20000000-0000-4000-8000-000000000002", auction_id: AUCTIONS[0].id, user_id: SELLER, parent_id: "20000000-0000-4000-8000-000000000001",
    content: "Yes, at 15,000 km at the dealer. The invoice is in the photos.", is_seller_reply: true, created_at: iso(-29 * H), author: { username: "baltic_m", role: "user" } },
];

const BIDS = [52500, 51000, 50000, 48000, 46500, 45000].map((amount, i) => ({
  id: `30000000-0000-4000-8000-00000000000${i + 1}`, auction_id: AUCTIONS[0].id, amount, created_at: iso(-(i * 5 + 1) * H),
  bidder_id: i % 2 ? ME : BIDDER, username: i % 2 ? "test_admin" : "rs_fan", country: i % 2 ? "EE" : "LV",
  bidder: { username: i % 2 ? "test_admin" : "rs_fan" },
}));

const NOTIFICATIONS = [
  { id: "40000000-0000-4000-8000-000000000001", user_id: ME, type: "outbid", auction_id: AUCTIONS[0].id, comment_id: null,
    actor_id: BIDDER, data: { amount: 52500 }, read_at: null, created_at: iso(-0.2 * H), auction: { title: AUCTIONS[0].title } },
  { id: "40000000-0000-4000-8000-000000000002", user_id: ME, type: "answer", auction_id: AUCTIONS[0].id,
    comment_id: "20000000-0000-4000-8000-000000000002", actor_id: SELLER, data: {}, read_at: null, created_at: iso(-3 * H),
    auction: { title: AUCTIONS[0].title } },
  { id: "40000000-0000-4000-8000-000000000003", user_id: ME, type: "listing_submitted", auction_id: AUCTIONS[4].id, comment_id: null,
    actor_id: SELLER, data: {}, read_at: iso(-20 * H), created_at: iso(-30 * H), auction: { title: AUCTIONS[4].title } },
  { id: "40000000-0000-4000-8000-000000000004", user_id: ME, type: "auction_ended", auction_id: AUCTIONS[3].id, comment_id: null,
    actor_id: null, data: { status: "sold", final_bid: 44750 }, read_at: iso(-40 * H), created_at: iso(-48 * H),
    auction: { title: AUCTIONS[3].title } },
];

const pickWatched = (a) => ({
  id: a.id, title: a.title, status: a.status, current_bid: a.current_bid, starting_bid: a.starting_bid, bid_count: a.bid_count,
  ends_at: a.ends_at, starts_at: a.starts_at, gallery_urls: a.gallery_urls, leading_bidder_id: a.leading_bidder_id,
});
const WATCHLIST = [
  { user_id: ME, auction_id: AUCTIONS[0].id, created_at: iso(-5 * H), auction: pickWatched(AUCTIONS[0]) },
  { user_id: ME, auction_id: AUCTIONS[2].id, created_at: iso(-6 * H), auction: pickWatched(AUCTIONS[2]) },
  { user_id: ME, auction_id: AUCTIONS[3].id, created_at: iso(-50 * H), auction: pickWatched({ ...AUCTIONS[3], leading_bidder_id: ME }) },
];

const TABLES = {
  notifications: NOTIFICATIONS,
  watchlist: WATCHLIST,
  auctions: AUCTIONS,
  profiles: PROFILES,
  comments: COMMENTS,
  bids: BIDS,
  bid_holds: [],
  auction_private: [{ auction_id: "10000000-0000-4000-8000-000000000005", reserve_price: null, requested_reserve: 48000, dealer_inspection_provided: true,
    dealer_name: "Demo BMW Centre", dealer_city: "Helsinki", dealer_country: "FI",
    dealer_inspection_date: new Date(Date.now() - 10 * 24 * H).toISOString().slice(0, 10), dealer_inspection_mileage_km: 36100,
    dealer_report_paths: [`${ME}/10000000-0000-4000-8000-000000000005/aaaaaaaa-0000-4000-8000-000000000001.pdf`,
      `${ME}/10000000-0000-4000-8000-000000000005/aaaaaaaa-0000-4000-8000-000000000002.jpg`],
    inspection_review_status: "pending", inspection_review_note: null, inspection_reviewed_by: null, inspection_reviewed_at: null, admin_notes: null, contact_notes: null, rejection_reason: null },
    // A rejected dealer report: the seller has until the deadline to choose (0016).
    { auction_id: "10000000-0000-4000-8000-000000000009", dealer_inspection_provided: true,
      dealer_name: "Example Car Service", dealer_city: "Tartu", dealer_country: "EE",
      dealer_inspection_date: new Date(Date.now() - 20 * 24 * H).toISOString().slice(0, 10), dealer_inspection_mileage_km: 20900,
      dealer_report_paths: [`${ME}/10000000-0000-4000-8000-000000000009/aaaaaaaa-0000-4000-8000-000000000003.pdf`],
      inspection_review_status: "rejected", inspection_review_note: "Not an authorised Porsche dealer",
      inspection_reviewed_at: iso(-24 * H), seller_decision_required: true, seller_decision_deadline: iso(29 * 24 * H),
      seller_decision: null, seller_decision_at: null, auction: { seller_id: ME } },
    // Another seller asked to withdraw the live M3 (0015).
    { auction_id: "10000000-0000-4000-8000-000000000001", withdraw_request_status: "pending",
      withdraw_reason: "The car was damaged in a hailstorm yesterday; the bonnet and roof are dented.",
      withdraw_requested_at: iso(-2 * H), auction: { seller_id: SELLER, status: "live" } },
    { auction_id: "10000000-0000-4000-8000-000000000006", rejection_reason: "The photos don't show the underside. Add them and submit again.", auction: { seller_id: ME } }],
  admin_actions: [],
  // A business profile waiting for a check (0043), for the profile page and Admin → Users.
  business_profiles: [{
    user_id: ME, company_name: "Example Motors OÜ", registry_code: "12345678", country: "EE", address: "Mere pst 1\n10111 Tallinn",
    email: "sales@example-motors.test", phone: "+3725123456", vat_number: "DE123456781", vat_status: "valid", vat_name: "Example Motors GmbH",
    vat_checked_at: iso(-2 * H), eu_law_confirmed_at: iso(-3 * H), consumer_notice_confirmed_at: iso(-3 * H), status: "not_checked",
    status_reason: null, checked_at: null, checklist: {}, authorisation_path: `${ME}/authorisation-aaaaaaaa-0000-4000-8000-000000000001.pdf`, submitted_at: iso(-3 * H),
  }],
  post_auction_turns: POST_AUCTION_TURNS,
  support_chats: [],
  support_chat_messages: [],
  support_threads: [],
  support_messages: [],
  chatbot_budget_alerts: [],
  post_auction_offers: POST_AUCTION_OFFERS,
  conversations: [],
  messages: [],
  viewing_requests: [],
  conversation_reports: [],
  listing_verifications: [],
  listing_checks: [],
  listing_check_costs: [],
  invoices: [],
};

const USER = { id: ME, aud: "authenticated", role: "authenticated", email: "test.admin@example.com",
  app_metadata: { provider: "email" }, user_metadata: {}, created_at: iso(-400 * H) };

// --- tiny PNG for every storage image ---------------------------------------
function png(w, h) {
  const rows = [];
  for (let y = 0; y < h; y++) {
    const row = [0];
    for (let x = 0; x < w; x++) row.push(40 + ((x * 120) / w) | 0, 44 + ((y * 60) / h) | 0, 52);
    rows.push(Buffer.from(row));
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32 ? zlib.crc32(body) >>> 0 : crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
const IMAGE = png(96, 64);

// --- Search (simplified copy of search_auctions / search_suggestions, 0012) ----
const SEARCH_ALIASES = { vw: "volkswagen", merc: "mercedes", amg: "mercedes amg", beemer: "bmw", bimmer: "bmw" };
const spaced = (t) => String(t ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const isYear = (w) => /^\d{4}$/.test(w) && +w >= 1950 && +w <= new Date().getFullYear() + 1;
function searchWords(q) {
  const out = [];
  for (const t of spaced(q).split(" ").filter(Boolean).flatMap((t) => spaced(SEARCH_ALIASES[t] ?? t).split(" "))) {
    const last = out[out.length - 1];
    const join = last && !isYear(t) && !isYear(last) &&
      ((/[a-z]$/.test(last) && /^\d/.test(t)) || (/\d$/.test(last) && /^[a-z]/.test(t)));
    if (join) out[out.length - 1] = last + t;
    else if (!out.includes(t)) out.push(t);
  }
  return out.slice(0, 8);
}
const compactOf = (a) => spaced([a.make, a.model, a.variant, a.title, a.year].filter(Boolean).join(" ")).replace(/ /g, "");
const matches = (a, words) => words.every((w) => (isYear(w) ? a.year === +w : compactOf(a).includes(w)));
const TAB_STATUS = { live: ["live"], newest: ["live"], ending: ["live"], upcoming: ["upcoming"], past: ["ended", "sold", "reserve_not_met"] };
function searchAuctions({ p_query, p_tab = "live", p_country, p_condition, p_limit = 48, p_offset = 0 }) {
  const words = searchWords(p_query);
  if (!words.length) return [];
  const rows = AUCTIONS.filter((a) => (TAB_STATUS[p_tab] ?? TAB_STATUS.live).includes(a.status))
    .filter((a) => p_tab !== "ending" || new Date(a.ends_at).getTime() <= Date.now() + 24 * H)
    .filter((a) => !p_country || a.location_country === p_country)
    .filter((a) => p_condition !== "clean" || a.condition_type === "clean")
    .filter((a) => p_condition !== "restored" || (a.condition_type === "restored_accident" && a.inspection_type === "authorised_dealer"))
    .filter((a) => matches(a, words));
  const key = p_tab === "newest" || p_tab === "upcoming" ? "starts_at" : "ends_at";
  const dir = p_tab === "newest" || p_tab === "past" ? -1 : 1;
  rows.sort((a, b) => dir * (new Date(a[key]).getTime() - new Date(b[key]).getTime()));
  return rows.slice(p_offset, p_offset + p_limit).map((a, i) => ({ ...a, sort_rank: p_offset + i + 1, total_count: rows.length }));
}
function searchSuggestions({ p_query, p_limit = 6 }) {
  const words = searchWords(p_query).filter((w) => !isYear(w));
  if (spaced(p_query).length < 2 || !words.length) return [];
  const groups = new Map();
  for (const a of AUCTIONS.filter((x) => !["draft", "rejected"].includes(x.status))) {
    for (const [kind, label, model, variant] of [[0, a.make, null, null], [1, [a.make, a.model, a.variant].filter(Boolean).join(" "), a.model, a.variant ?? null]]) {
      const g = groups.get(label) ?? { kind, label, make: a.make, model, variant, listing_count: 0 };
      g.listing_count++;
      groups.set(label, g);
    }
  }
  return [...groups.values()]
    .filter((g) => words.every((w) => spaced(g.label).replace(/ /g, "").includes(w)))
    .sort((a, b) => a.kind - b.kind || b.listing_count - a.listing_count || a.label.localeCompare(b.label))
    .slice(0, p_limit)
    .map(({ kind: _kind, ...g }) => g);
}

// --- PostgREST-style filtering -------------------------------------------------
const RESERVED = new Set(["select", "order", "limit", "offset", "on_conflict", "columns"]);
function applyFilters(rows, params) {
  let out = rows;
  for (const [key, raw] of params) {
    if (RESERVED.has(key) || key.includes(".")) continue; // embedded filters are ignored
    const [op, ...rest] = raw.split(".");
    const value = rest.join(".");
    if (op === "eq") out = out.filter((r) => String(r[key]) === value);
    else if (op === "is" && value === "null") out = out.filter((r) => r[key] === null || r[key] === undefined);
    else if (op === "neq") out = out.filter((r) => String(r[key]) !== value);
    else if (op === "not" && value === "is.null") out = out.filter((r) => r[key] !== null && r[key] !== undefined);
    else if (op === "in") {
      const set = new Set(value.replace(/^\(|\)$/g, "").split(",").map((v) => v.replace(/^"|"$/g, "")));
      out = out.filter((r) => set.has(String(r[key])));
    }
  }
  const limit = Number(params.get("limit"));
  return limit > 0 ? out.slice(0, limit) : out;
}

function send(res, status, body, headers = {}) {
  // Like real Supabase, let browsers read Content-Range (used for counts).
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "Content-Range",
    ...headers,
  });
  res.end(body === undefined ? "" : JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", BASE);
  const path = url.pathname;

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,HEAD,OPTIONS",
      "Access-Control-Allow-Headers": "*",
    });
    return res.end();
  }

  if (path.startsWith("/storage/v1/object/public/")) {
    if (path.endsWith(".pdf")) {
      res.writeHead(200, { "Content-Type": "application/pdf" });
      return res.end("%PDF-1.4\n%%EOF\n");
    }
    res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "public, max-age=3600" });
    return res.end(IMAGE);
  }
  // createSignedUrl: like Storage, answer with a relative signed URL.
  if (path.startsWith("/storage/v1/object/sign/")) {
    return send(res, 200, { signedURL: `${path.replace("/storage/v1", "")}?token=a11y-signed` });
  }
  if (path.startsWith("/storage/v1/")) return send(res, 200, { Key: "ok" });

  if (path === "/auth/v1/user") {
    const auth = req.headers.authorization ?? "";
    return auth === `Bearer ${ACCESS_TOKEN}` ? send(res, 200, USER) : send(res, 401, { code: 401, msg: "Invalid token" });
  }
  if (path.startsWith("/auth/v1/admin/users/")) {
    const id = path.split("/").pop();
    return id === ME ? send(res, 200, USER) : send(res, 200, { ...USER, id, email: "mari.maasikas@example.com" });
  }
  if (path.startsWith("/auth/v1/")) return send(res, 200, {});

  if (path === "/rest/v1/rpc/server_time") return send(res, 200, new Date().toISOString());
  if (path === "/rest/v1/rpc/get_bid_history") {
    let body = "";
    for await (const chunk of req) body += chunk;
    const id = JSON.parse(body || "{}").p_auction_id;
    return send(res, 200, BIDS.filter((b) => b.auction_id === id).map(({ bidder_id, bidder, auction_id, ...b }) => ({ ...b, is_mine: bidder_id === ME })));
  }
  const TERMS_VERSION = "2026-11-draft-1";
  if (path === "/rest/v1/rpc/current_bidding_terms_version") return send(res, 200, TERMS_VERSION);
  if (path === "/rest/v1/rpc/bidder_status") {
    return send(res, 200, { profile_complete: true, terms_accepted: false, current_version: TERMS_VERSION });
  }
  if (path === "/rest/v1/rpc/accept_bidding_terms") {
    return send(res, 200, { profile_complete: true, terms_accepted: true, current_version: TERMS_VERSION });
  }
  if (path === "/rest/v1/rpc/search_auctions" || path === "/rest/v1/rpc/search_suggestions") {
    let body = "";
    for await (const chunk of req) body += chunk;
    const args = JSON.parse(body || "{}");
    return send(res, 200, path.endsWith("search_auctions") ? searchAuctions(args) : searchSuggestions(args));
  }
  if (path.startsWith("/rest/v1/rpc/")) return send(res, 200, null);

  const table = path.replace("/rest/v1/", "");
  const rows = TABLES[table];
  if (!rows) return send(res, 404, { message: `mock: unknown table ${table}` });
  if (req.method !== "GET" && req.method !== "HEAD") return send(res, 201, []);

  // Like RLS: drafts and rejected listings only for their (signed-in) seller and admins.
  const auth = req.headers.authorization ?? "";
  const signedIn = auth === `Bearer ${ACCESS_TOKEN}` || auth === "Bearer a11y-service-role-key";
  const visible = table === "auctions" && !signedIn ? rows.filter((r) => !["draft", "rejected"].includes(r.status)) : rows;
  const result = applyFilters(visible, url.searchParams);
  const range = { "Content-Range": `0-${Math.max(0, result.length - 1)}/${result.length}` };
  if (req.method === "HEAD") return send(res, 200, undefined, range);
  if ((req.headers.accept ?? "").includes("vnd.pgrst.object")) {
    return result.length === 1
      ? send(res, 200, result[0], range)
      : send(res, 406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" });
  }
  return send(res, 200, result, range);
});

server.listen(PORT, "127.0.0.1", () => console.log(`mock supabase on ${BASE}`));
