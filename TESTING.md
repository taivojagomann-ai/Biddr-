# Testing Biddr

Biddr has two automated test suites and one manual checklist.

| What | Command | Runs against |
| --- | --- | --- |
| End-to-end tests (every process on the site) | `npm run test:e2e` | A local Supabase stack, local mail catcher and stripe-mock |
| Migration check (every migration can run twice) | `npm run test:migrations` | The same local database |
| Accessibility scan with a fake database | `npm run test:a11y` | A small mock of Supabase |
| Things a computer can't check | [MANUAL_TESTS.md](MANUAL_TESTS.md) | The real site, by a person |

All of them run on every pull request and on every push to `main` (`.github/workflows/e2e.yml`). A pull request with a failing test shows a red cross.

## Safety: nothing touches production

- The tests only talk to `127.0.0.1` / `localhost`. Both the test helpers (`e2e/support/env.ts`) and the migration script refuse anything else.
- No real keys are used. The Supabase keys are the public demo keys every local Supabase stack uses. The Stripe key is the fake `sk_test_e2eonly`, sent to stripe-mock, never to Stripe. `E2E_STRIPE_MOCK=true` only works with a test key, so it can't be switched on in production by accident.
- Emails go to Mailpit, the mail catcher in the local stack. Nothing is sent to a real inbox.
- Every test creates its own users and auctions, so tests never depend on each other or on existing data.

## Running the end-to-end tests on your computer

You need Node.js 20, Docker Desktop (running) and about 5 GB of free disk space.

1. Install the packages and the test browser (once):

   ```bash
   npm install
   ```

   ```bash
   npx playwright install chromium
   ```

2. Start the local Supabase stack. The first start downloads the Docker images and takes a few minutes. It applies every migration in `supabase/migrations` to a new, empty database:

   ```bash
   npx supabase@2.122.1 start
   ```

3. Start stripe-mock (a fake Stripe that runs on your computer):

   ```bash
   docker run -d --rm --name biddr-stripe-mock -p 12111:12111 stripe/stripe-mock:v0.206.0
   ```

4. Run the tests. The first run builds the site (`next build`) into `.next-e2e` and starts it on http://localhost:3100:

   ```bash
   npm run test:e2e
   ```

   To watch the tests run and step through them, use the Playwright UI instead:

   ```bash
   npm run test:e2e:ui
   ```

5. If something fails, open the report. It has a screenshot, and a trace of every failed test that you can step through:

   ```bash
   npx playwright show-report e2e-report
   ```

6. Check that every migration can run twice:

   ```bash
   npm run test:migrations
   ```

7. When you're done:

   ```bash
   npx supabase@2.122.1 stop
   ```

   ```bash
   docker stop biddr-stripe-mock
   ```

Tips:

- While the local stack runs, you can read every sign-in email the tests sent at http://127.0.0.1:54324 (Mailpit).
- To run one area only, add the file name: `npm run test:e2e -- 05-bidding`.
- To run only the desktop (Berlin) or phone (Tallinn) project: `npm run test:e2e -- --project=desktop-berlin`.
- After changing app code, stop any server you started yourself on port 3100; the tests rebuild the site when nothing is running there.
- `scripts/e2e-server.sh` builds and starts the test server by hand, with the same settings the tests use.

## How the tests are set up

- **Projects.** Every test runs twice: on a desktop Chromium at 1440 × 900 in the Europe/Berlin time zone, and on a phone (Pixel 7, 390 × 844) in the Europe/Tallinn time zone. Layout checks also run at 320 px. The database-only areas (1 and 11) run on desktop only.
- **Users.** `e2e/global-setup.ts` creates the named users through the Supabase admin API at the start of each run: an admin with a two-factor (TOTP) app, two sellers (private and dealer), three bidders and one user with an unfinished profile. Tests sign in by setting a real session cookie, so they don't have to go through the sign-in form each time; the admin also passes two-step verification with a code generated from its authenticator secret (otplib). Area 2 tests the sign-in form itself with real emails from Mailpit.
- **Time.** Tests don't wait for clocks. They set start and end times in the data and run the scheduled SQL jobs (`advance_auction_states`, `notify_watch_ending_soon`, `inspection_decision_job`) directly.
- **Card holds.** stripe-mock answers the Stripe calls. A successful card check is simulated with a signed `payment_intent.amount_capturable_updated` webhook (a PaymentIntent in `requires_capture`). The real card form (Stripe Elements) is in the manual checklist. stripe-mock can't validate one field the app sends (`payment_method_types`), so the test client drops that single field. Real Stripe always gets the full request.
- **Files.** `e2e/specs/` has one file per area. `e2e/support/` has the helpers that create users, auctions, holds and bids, read emails, and fill in the sell form. `readyBidder` has a €3,500 hold (covers any bid); `bid()` raises a smaller hold to the buyer fee first, like the bid dialog; `soldAuction` models holds placed before migration 0044 (€500) unless `fullHold: true`.

## What each area covers

| # | File | Covers |
| --- | --- | --- |
| 1 | `01-database-security` | Row-level security and column grants: private data, other people's holds, role and verification fields, seller-locked columns, direct bid inserts, draft visibility, storage folders, admin and cron routes, admin rights only after two-step verification |
| 2 | `02-auth-profile` | Email code (from Mailpit; the email has the code and no link, and says it lasts 10 minutes), a wrong code ("That code is wrong"), a code older than 10 minutes ("That code has expired, request a new one"), the right code after a wrong try, unsafe redirects, profile setup and validation (27 EU countries), sign out, protected pages |
| 3 | `03-home` | Tabs and their order, Ending next, search (codes, spaces, aliases, accents, years), suggestions by keyboard, country and history filters, New badge, two cards per row at 390 and 320 px, live price updates |
| 4 | `04-auction-page` | Inspected and accident-repaired cars, dealer sellers, the View on map link, seller card (stats, no private details), info tips, sharing, Open Graph tags, watching, previews of drafts and rejected listings |
| 5 | `05-bidding` | Bid dialog steps in order and skipped when done, terms (both boxes, version stored), card check through a signed webhook, every place_bid rule and error, anti-sniping, two equal bids at once, buyer's premium at €5,000/€7,000/€70,000/€100,000, live updates across two browsers, outbid notice, auto-watch |
| 6 | `06-comments` | Who can post, questions and replies, Seller and Biddr team labels, live updates, links to a comment, database rules |
| 7 | `07-sell-flow` | Validation on every step, draft kept on the device, preview, private and dealer sellers, accident-repaired cars, dealer inspection report (private upload), duplicate VIN |
| 8 | `08-admin` | Admin sign-in (the admin link and Google-only dialog, two-step code, first-time authenticator setup), queue and tabs, approve (checklist), reject, move back to review, report accept/reject, the seller's choice and the daily deadline job, pricing, extend, withdraw, withdrawal requests, activity log, demo data |
| 9 | `09-seller-dashboard` | My listings statuses, withdrawing before bidding opens, requesting a withdrawal while live |
| 10 | `10-notifications-watchlist` | Every notification type, never about your own action, none for demo listings, no duplicates, the live bell, mark as read, watchlist tabs and remove |
| 11 | `11-lifecycle` | `advance_auction_states` (live, sold, reserve not met, ended), bids after the end, hold release against stripe-mock |
| 12 | `12-copy-consistency` | Forbidden phrases from DECISIONS.md in the code and on every page, title and meta description, the fixed bidding numbers, navigation names, times in the viewer's zone with its abbreviation (CET in Berlin, EET in Tallinn) |
| 13 | `13-accessibility` | axe (WCAG 2.2 AA) on every page at desktop and phone size, and the bid and sell flows done with the keyboard only |
| 14 | `14-demo-data` | Loading and removing demo data in the admin. It removes every demo listing, so it runs alone after all other tests (the `after-all` project) |
| 15 | `15-history-reports` | Vehicle history reports (carVertical): the optional sell-form question, file and link rules, admin accept (checklist and summary) and reject, the badge, tip and summary, the share link only with permission, the seller's response to a rejection, the no-report notice with the carVertical link (VIN filled in; affiliate parameters and commission line only when set), the older-car note, database rules |
| 16 | `16-payments` | The test-mode banner, the 3-D Secure return path of the card check (approved reopens the bid dialog, declined says so), webhooks stored and handled once with signatures checked, the admin's Payments section |
| 17 | `17-buyer-premium` | The winner pays the buyer's premium: partial capture from the hold, the rest charged off-session, the full premium after an expired hold, authentication required (72 hours, Complete payment), declined, demo listings never charged, contact exchange only after payment, RLS, and the admin Payments page (filters, Retry charge, Mark as cancelled, Refund premium). Stripe outcomes come from the test-only simulator in `lib/stripe-sim.ts` |
| 18 | `18-gallery` | The full-screen photo viewer: opening by click, tap and the enlarge button, moving through every section with keys, arrows, thumbnails and swipes (also a swipe that starts on a button), zoom by click, wheel, pinch, double-tap and buttons, panning while zoomed, closing with Close, Escape, swipe down and the back button, focus returning to the photo, nothing overflowing at 390 and 320 px |
| 19 | `19-car-makes` | The complete car make list: the list itself (135 makes, popular makes, aliases), search ignoring case, accents and punctuation with word starts and popular makes first; the Make combobox by keyboard (↓/↑, Enter, Escape, Alt+↓, Tab), the popular list, choosing by click, an alias typed and left; the "Other" path (saved with `make_other`, admins notified, the note on the review page, still approvable); model suggestions; old drafts; the admin editor; home search finding Škoda and Citroën |
| 20 | `20-invoices` | Invoices for the buyer's premium: one per paid premium (also issued later if missed), VAT included at the car country's rate (Estonia 24%, Germany 19%), Biddr's details and the buyer in the snapshot, both payments listed, numbers without gaps, invoices that can't be changed or deleted, the PDF for the winner only (others 404, signed out 401, RLS), a credit note after a refund, and the admin's invoice list, VAT totals and CSV; the PDFs' fonts: a long Estonian/Finnish/German/Dutch name and title render in Archivo (Regular, Bold, Expanded ExtraBold) on A4 without errors for both the invoice and the receipt, and a Cyrillic/Greek name falls back to Liberation Sans |
| 21 | `21-buyer-did-not-pay` | The winner doesn't pay: one reminder 24 hours before the deadline; after it, "Buyer didn't pay", the hold part kept and invoiced, the winner blocked (bidder_status, place_bid, no new holds, the bid dialog, My purchases, profile), seller and admins told; the seller offers the car to the next bidder (accept and pay, then contacts, "Pay the seller by" and Sale completed; decline; expiry) or relists it (one new draft, reviewed like any listing); a second-chance buyer who doesn't pay isn't blocked; Admin → Payments "Buyer didn't pay" and Admin → Users lifting a block |
| 22 | `22-messages-reports` | Messages after a sale: opened only when the premium is paid; buyer and seller write live (Realtime), "Sent" turning into "Seen" when the other opens it, three dots while the other types (a private channel only the two parties can join), a Biddr decision refreshing the report status by itself, links stay text, one notification until read, reading clears it; strangers can't read or write, no direct inserts, empty, too long, 30 per 10 minutes, read-only after the sale, never edited; deleted after 3 years. Report a problem: the right reasons per party ("buyer hasn't paid" only after 7 days), validation, admins told, status for the reporter only. Admin → Reports: conversation shown while open and every view logged, in review, Biddr support message, blocking from selling (the sell page and database refuse), resolving as "sale failed" (reporter told, decision in the conversation), conversation hidden once resolved, lifting the selling block |
| 23 | `23-emails` | Emails to the winner and seller (to Mailpit): "You won" and "premium paid" with the invoice PDF and the seller's details, "sold" and the buyer's details, sent once each; payment needed with the deadline in the recipient's time zone (EET); buyer didn't pay (winner and seller) and the second-chance offer; admins and other notification types aren't emailed; the job needs the cron secret |
| 35 | `35-hold-full-fee` | The card hold covers the whole buyer fee (migration 0044): the database refuses a bid the hold doesn't cover (`HOLD_TOO_SMALL`) or whose renewal failed (`HOLD_RENEWAL_NEEDED`); `/api/stripe/hold` sizes the hold from the bid (fee plus 20%, at most €3,500), raises it by incremental authorisation or replaces it with a new hold (old one cancelled after), and waits for the member when the bank asks; `/api/stripe/reauthorize` renews holds that would lapse before the auction ends and, when the bank refuses, keeps the bids, blocks new ones, notifies once and recovers when a card is added; settlement captures the whole fee from a full hold. Hold ids tell the simulator what to do (`amt1500`, `noincr`, `expiring`, `authreq`, `declined`; see `lib/stripe-sim.ts`); a bigger bid than the buffer covers gets a new hold and the old one is cancelled after it is authorised (never an incremental authorisation: the simulator refuses a hold that asks for one); the card-check error report is for signed-in members |
| 36 | `36-legal-acceptance` | Legal acceptances (migration 0045): the database refuses a bid without the Bidding Terms section 7 confirmation and takes it once per auction; the bid dialog asks for it; a newly published Terms text asks members to accept again (and one that applies later does not yet); only Terms and Privacy can be accepted that way; the sign-up box; an auction remembers the texts that applied. |
| 37 | `37-legal-texts` | The legal pages show every line of `docs/terms-final.txt` unchanged and in order (Terms 22 sections, Bidding Terms 12, Privacy 11), with no version label or draft note, dated by their publication (migration 0046). |
| 38 | `38-cancellation-fee` | Fee amounts (350 with no bids, buyer fee on the highest bid, at least 350), one open case per auction, the overdue block on bidding (`FEE_BLOCKED`) lifted by payment, drafts and waived cases block nothing, the daily job (reminder day 7, overdue day 15, once each, secret required), the notice on My listings and /sell |
| 39 | `39-listing-reports` | Report this listing: signed-out visitor with an email, signed-in member without, too short / no email / a second open report / the hourly limit, a draft can't be reported, other members can't read reports (the selfie consent checkbox is covered in specs 25 and 28) |
| 40 | `40-auction-integrity` | Cancelling a bid (high bid and leader worked out again, audit row, bidder told, the bidder can bid again, only live auctions, service role only), declaring a result void (withdrawn, open payment cancelled, everyone told, new draft; refused after the buyer fee is paid), and that a premium seat doesn't change the default list or search order (Terms 12) |
| 41 | `41-cookie-consent` | The cookie banner (nothing requested from Google before a choice or after Reject; Consent Mode defaults denied; Reject and Accept equal; Accept grants only analytics; Cookie settings changes the choice; footer link to the Cookie Policy) and that a YouTube video loads no frame before Play video |
| 42 | `42-close-account` | Closing is refused with reasons (live listing, live bid, unpaid buyer fee, open transaction and its 60-day end, cancellation fee, block, admin) and the profile page lists them with the privacy contact; closing removes personal data, keeps drafts out and fraud-rejected listings in, keeps legal acceptances, sends the confirmation, ends sign-in and frees the email; the 12-month job; admins can't close from the page; the functions are service-role only |
| 43 | `43-admin-notices` | Pausing a live auction (no bids while paused, "Auction paused" in the bid box, the close job skips it, resuming moves the end forward by the pause with at least 15 minutes left, seller and bidders told); extending and withdrawing need a reason and send the statement of reasons (email with the closing challenge line); Business Sellers: 30 days' notice only when a checked account is ended, daily job ends it, suspension and rejection are immediate; "Result void" label |
| 44 | `44-report-purge` | Files of a report are deleted 12 months after the auction (dealer and history uploads and the public copy), the note "Report provided. File removed after 12 months." and the Dealer inspected badge stay, a recent auction is untouched, a second run does nothing; an open seller cancellation case, listing report, chargeback or "Report a problem" case stops the purge until it is closed; the Stripe webhook records disputes as open and closed |
| 45 | `45-admin-layout` | Sidebar sections in order with a divider before Settings; every admin page is reachable from a section's tab bar (`nav` named after the section, `aria-current="page"` on the current tab, the section is marked in the sidebar, one h1); tabs ≥ 44 px, active tab bold with a 2 px underline; one auction's page keeps the Auctions section; section badges are the sum of their tabs' badges, tab badges only on action items and matching the data; on phones the tab bar scrolls sideways; the dashboard rows and glance numbers; old `/admin?tab=...` links redirect; search by auction title and id and by username; non-admins get 404 from the pages, the search and the counts; list pages have no back links and share one heading/description/spacing; detail pages have one back link to the item's tab (keeping the list's filters); on phones the sidebar is a drawer (focus stays inside, Escape closes) |
| 46 | `46-environments` | A non-production build: `robots.txt` disallows everything, every page has `noindex, nofollow` and the orange "Test environment – payments are not real" banner in the page flow (not fixed). The test builds set `NEXT_PUBLIC_ANALYTICS_IN_TESTS=true` because analytics are otherwise off outside production; the build check (`lib/env-check.mjs`): production with test keys is refused unless the pre-launch gate is on, and the other rules (live keys on staging, mixed modes) stay |
| 47 | `47-prelaunch-gate` | A second app server (port 3101, same build) runs with `PRELAUNCH_MODE=on`: without the cookie `/` shows the Coming soon page (label, h1, photo with its alt text, the three points, the signup section; logo-only header, logo and Cookie settings in the footer; accessible, no sideways scroll at 320, 390, 768 and 1280 px, noindex, no orange test banner) and every other page, the legal pages (`/terms`, `/terms/bidding`, `/privacy`, `/cookies`) included, redirects to `/` with a 302 and the page has no legal links; `/test`, `robots.txt`, the icon, the Stripe webhook, the cron routes, the auth callback and the launch list route are reachable; a wrong password is refused with no cookie; 10 wrong tries an hour then even the right password is refused; the right one sets a 30-day secure, httpOnly, SameSite=Lax cookie, shows the site (the test banner shows, the legal pages open, noindex), is still noindex with `robots.txt` disallowing everything, no Google Analytics and no cookie banner (the team is not counted); without the cookie the public gets the cookie choice (no Cookie Policy link), Google loads only after Accept and never after Reject; Leave preview clears it; a made-up cookie gives nothing; the normal server (gate off) has no gate |
| 48 | `48-launch-signup` | The launch list on Coming soon (gate server, no cookie): the form stores the address (lower case, one row per address) and one email "New launch list signup" reaches `hello@biddr.org`, nothing goes to the visitor, the result shows inline in an `aria-live` region without leaving the page (accessible); the same address twice is stored and announced once; a bad address gets a clear error; the honeypot stores nothing; 5 tries per visitor per hour and the sixth is refused, another visitor is not affected; the browser cannot read the table; the route answers 404 when the gate is off |
| 49 | `49-auction-end` | The end of an auction (DECISIONS.md points 45, 46 and 47; the ring shows with 30 s left, real and demo listings; the `?endview=` preview switch works on test sites and is ignored on the live site; settling at the end time: the settle route closes a due auction at once and does nothing for a running, paused, settled or unknown one, and the page shows the result at 0:00 without a reload): the shared rules (formats "1d 2h", "5h 12m", "42m", "4:37"; phases; paused auctions are not over; the win state needs the server's settlement; what is announced); an auction past its end time but not yet closed by the job is missing from the live, newest and ending lists and its page says "Bidding closed" (never "Closing…"/"Finishing…") with no bid button (accessible); the ring shows in the last minute (orange), turns red in the last 10 s and the panel closes at 0:00 with no reload; a late bid takes the panel back to normal and is announced; the phone bar has the same states; the winner sees "You won!", the buyer fee and the pay button, and the confetti once, only after settlement (not at 0:00), none after a reload or with reduced motion; others see "Sold"/"Reserve not met"/"Ended" and "See similar cars" The winner's confetti is remembered per settlement (auction id + end time): an earlier win of the same auction id, as after "Reset for testing", does not silence the next one; clearing the memory touches only that auction (DECISIONS.md point 61). |
| 50 | `50-safe-areas` | iPhone safe areas (DECISIONS.md point 48), by setting the page's `--safe-*` variables (a browser cannot create a real inset): with a left or right notch in landscape the header, page containers, the phone bid bar and the Help button clear it; the bid bar sits above the home indicator and still reaches both screen edges; with no inset (and on desktop) every value is the usual 16 px; no sideways scrolling |
| 51 | `51-test-reset` | "Reset for testing" (DECISIONS.md point 52, staging only): the shared rule (staging + Stripe test key only; production, other values and a live key are refused with 403, the button is hidden); the route (signed out 401, another seller 403, bad minutes 400, a draft 409); the button on My listings (label, "Test only" badge, confirm text, minutes input); a reset clears bids, holds, payments, offers, seat purchases and waitlist, documents, conversations and notifications, keeps the listing, restarts it as live for the chosen minutes and logs `test.reset`; the next end makes a fresh payment for the new winner; settlement cancels a payment that belongs to an earlier end |
| 52 | `52-rpc-access` | Who may call which database function through the API (DECISIONS.md point 55, migration 0058): trigger and server-only functions are refused for signed-out and signed-in callers (and `advance_auction_states` still works for the server); member functions refuse a signed-out caller; an outsider cannot act on or read another pair's conversation or another seller's listing; the bid history returns no user ids and marks only the caller's own bids; search suggestions carry no private data; `security_audit()` is empty |
| 53 | `53-code-scanning` | Code-scanning fixes (DECISIONS.md point 56), pure functions: the listing video link (YouTube and Vimeo hosts, https only, embed built from the id; `youtube.com.evil.com`, `evil.com/?youtube.com`, http, ports and credentials are refused), the markup stripper (no tag left behind, however nested) and the pre-launch cookie (signed with the server's secret, not the password alone; no secret = nothing accepted; expired or tampered cookies refused); nesting deeper than the repeat limit still leaves no comment opener |
| 54 | `54-zod-messages` | zod 4 migration (DECISIONS.md point 58), pure functions: the built-in messages keep zod 3's wording (missing, wrong type, enum, literal, length, number, email, url, datetime, union, discriminated union, "float"); a message written in a schema wins; any 8-4-4-4-12 hex id is accepted and a missing id says "Required"; the price step and the car step give one message, not a second one from the check that follows a failed field; the sell steps and the business profile keep their texts; no file imports `zod` directly (everything goes through `lib/zod.ts`) |
| 55 | `55-listing-videos` | The listing videos (DECISIONS.md point 62), on the desktop and the phone project: the repair video takes the same YouTube/Vimeo links as the cold start video (stored normalised, `null` when empty or missing in an older draft; the admin and seller edit schema agrees); both videos share the gallery's Video tab, "Watch cold start" under the main photo opens it (or "Watch repair video" when that is the only one), each video loads nothing from the provider until its own Play, and a link that is not YouTube or Vimeo gives no tab and no button. Also: spec 07 fills the repair video in the sell form (hint, bad link refused, stored), spec 41 plays the video through the tab, and the accessibility suite scans the Video tab at desktop and phone width. |

No tests are marked `test.fixme` today. When a test finds a gap that needs a product decision or a feature that isn't built yet, mark it `test.fixme` with a comment saying why.
