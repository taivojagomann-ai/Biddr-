# Terms audit: what the legal texts say and what the code does

Checked on 2026-12-11 against `main` (after PR #99); updated on 2026-12-12 for PRs #100–#105 (cookies and analytics, close account, admin notices and reasons, report purge). Rows changed by those PRs say so. Sources: `content/legal/terms.md` (Terms and Conditions, "T"), `content/legal/bidding-terms.md` (Bidding Terms, "B"), `content/legal/privacy.md` (Privacy Policy, "P").

Legend: ✅ the code does what the text says · ⚠️ partly, or the text and the code differ in a detail · ❌ the text promises something the code does not do · ❓ could not be verified from the code (depends on operations, Stripe settings or an admin's manual work).

The legal wording was not changed. Where text and code differ, the last column says which side to change. Items marked "owner decision" need you to choose.

## 1. Clause by clause

### Terms and Conditions

| Clause | What the text says | What the code does (file) | |
|---|---|---|---|
| T1 | Operator, registration number, address | `COMPANY_DETAILS` in `lib/site.ts` and the legal texts still hold `[Registration Number]` and `[Registered Address]` placeholders | ⚠️ fill in before launch |
| T1 | Accepting Terms, Bidding Terms and Privacy on account creation | Signup checkbox (`app/account/setup/setup-form.tsx`), acceptance stored with version (`legal_acceptances`, migration 0045, `lib/legal.ts`); re-accept modal when a text changes | ✅ |
| T3 | 18+ | Checkbox "I am 18 or older" at setup and in the bidding terms form (`setup-form.tsx`, `components/bidding-terms-form.tsx`). Nothing checks the age (no date of birth). Stripe Identity (when used) checks the document | ⚠️ self-declaration only; acceptable for a platform, state so if asked |
| T3 | One account per person | No technical check (no duplicate email/phone/card detection). Admin can block users by hand | ⚠️ not enforceable by code today; owner decision whether to add a card-fingerprint check |
| T3 | We may ask for identity, authority to sell, company or payment verification | Stripe Identity, listing checks, business profile check, card check before bidding (migrations 0030, 0043; `lib/listing-checks`) | ✅ |
| T4 | Buyers act as private users; business bidding not allowed | Only a declaration in the bid terms form; no technical check | ⚠️ declaration only |
| T4, B11 | We may cancel a bid or winning result | Admin → auction → "Cancel this bid", "Declare the result void" (PR #99, migration 0049, `lib/integrity.ts`) | ✅ |
| T5.1 | Business sellers register before listing; listing scheduled only after the profile is checked | Business profile, VIES check, admin check, scheduling gate (migration 0043) | ✅ |
| T5.2–5.3 | Seller warranties, honest photos, no AI edits | Seller checkbox at listing; fake-listing checks (registration document, selfie challenge, Vision/AI comparison) | ✅ for what is checkable; photo-editing detection is not done ❓ |
| T5.4 | Vehicle must stay available; no withdrawal or off-platform sale during the auction | Seller withdrawal is a tracked case (`lib/cancellation.ts`); off-platform sales are not detected | ⚠️ withdrawal ✅, off-platform ❌ (see T6) |
| T5.5 | Seller sells at the final price; fee always on the winning bid | Fee computed from the winning bid; seller/buyer price changes do not change fees | ✅ |
| T5.6 | Seller cancellation fee: equal to the buyer fee, min €350, €350 if no bids, invoice payable in 14 days, features blocked until paid, exemptions | PR #97 (migration 0047): cases, exceptions, invoice PDF, 14-day reminder and overdue job, `FEE_BLOCKED` on creating/scheduling listings, bidding and paid features; account, messages and ongoing sales stay available | ✅ |
| T5.6 | We "may also suspend your account" | Admin can block selling by hand | ✅ |
| T5.7 | Consumer law applies to business sales | Consumer notice on business listings (migration 0043); refunds on withdrawal handled by admin | ✅ |
| T6 | No off-platform deals to avoid fees; buyer fee payable if sold off-platform within 6 months; seller fee too if during the auction | Contact details in messages are hidden until the buyer fee is paid (migration 0029); a notice in the post-auction panel (`OFF_PLATFORM_NOTICE`). **Nothing detects an off-platform sale or charges the fee afterwards** | ❌ the fee can only be claimed by hand; recommendation: keep as is for launch (it is a deterrent clause), add an admin "Off-platform sale" case later reusing the cancellation-case tooling |
| T7 | Prohibited conduct | Self-bidding refused by the database (`OWN_AUCTION` in `place_bid`); the rest by admin review and reports | ✅ for self-bidding, otherwise manual |
| T8 | Questions and comments public; auction record stays visible; we may review messages | Public Q&A; ended auctions public; messages with reported-conversation review for admins (`/admin/messages`) | ✅ |
| T9 | Third-party reports are third parties' responsibility; support assistant answers are general information | carVertical and dealer inspection sections; assistant disclaimer in the chat panel | ✅ |
| T10 | Buyer fee 5%, min €350, max €3,500, incl. VAT | `lib/pricing.ts` and `public.buyers_premium()` | ✅ |
| T10 | Featured listing: optional paid placement; price, duration, scope shown before purchase; no refund once the auction started | Premium seat (default €29, `lib/premium-seat.ts`); price and scope shown; automatic refund only before the auction goes live; later refunds manual | ✅ |
| T10 | Authorise Stripe to charge the payment method for fees | Card saved at first bid; premium charged off-session at settlement (`lib/settlement.ts`) | ✅ |
| T10 | Chargeback: may suspend and recover costs | Manual (admin Payments, block) | ❓ |
| T11 | VAT included; reverse charge for EU business sellers with valid VAT number on Featured listings | `lib/invoice/vat.ts`; reverse-charge on premium seats (PR "Business sellers") | ✅ |
| T12 | Ordering by status and end time and chosen filters; Featured is labelled, shown in a separate area, and does not change default order | Carousel only on Live without filters; "Featured" label; PR #99 test `40-auction-integrity` proves a premium seat does not change search or list order | ✅ |
| T13 | Cancel bid, pause, extend, restart, cancel an auction, void a result; inform users; re-run where possible | Cancel bid and void result with notifications and optional relist draft (PR #99). PR #104 (migration 0051, DECISIONS 28) added pause/resume with the end time moved forward, extend and withdraw with reason categories and notices to the seller and every bidder | ✅ since PR #104: pause/resume (`admin_pause_auction`), extend and withdraw have reason categories and notify the seller and bidders (`lib/notices.ts`). "Restart" is done as a relist draft (also on void) |
| T13 | System records are decisive evidence | Bids, admin actions and notifications are stored; `admin_actions` log | ✅ |
| T14 | Statement of reasons when restricting content or accounts | One statement-of-reasons template (`lib/notice-shared.ts`) used by pause, extend, withdraw, blocks (bidding, selling, messaging), Business Seller decisions and the listing-report reporter, with the closing line about challenging within 6 months (PR #104) | ✅ |
| T14 | Report function; reporter is told the decision | "Report this listing" (PR #98, `lib/listing-reports.ts`, Admin → Listing reports with decision and note) | ✅ for the report; the reporter is told by an in-app notice with the reasons (PR #104; signed-in reporters), the email is the existing reply ✅ |
| T14 | 6-month appeal by email or by replying | Email only; no in-app appeal form | ⚠️ acceptable as written |
| T14 | 30 days' notice before ending a Business Seller account | "End account" starts a 30-day notice (`terminates_at`, daily job `business-terminate-due`); immediate only for legal requirement, breach of the terms or manipulation/fraud; "Mark as checked" reverses it (PR #104) | ✅ |
| T18 | 15 days' notice before changes take effect; changes do not apply to auctions in progress | PR #96: admin publish with 15-day notice and per-auction terms version (`auction terms`, migration 0045) | ✅ |
| T19 | Close account if no active auctions, open transactions or unpaid fees | Profile → "Close your account" (PR #102, migration 0050, DECISIONS 27): refused with the reasons listed while a listing is active, a bid is live, a fee or cancellation case is open or a block is in force; otherwise anonymises the profile, ends sessions, keeps invoices, bids and ended listings | ✅ |
| T20–22 | Governing law, contact | Footer and text carry the addresses (hello@, support@, privacy@biddr.org) | ✅ |

### Bidding Terms

| Clause | What the text says | What the code does (file) | |
|---|---|---|---|
| B1 | 18+, account, private bidder; identity or card may be required | See T3, T4. Card check before first bid | ✅ / ⚠️ |
| B2 | Bids binding; cannot withdraw | `place_bid` has no withdraw; only admin cancel | ✅ |
| B3 | Up to 7 days | `MAX_AUCTION_DAYS = 7` (`lib/admin-schemas.ts`) | ✅ |
| B3 | Last 2 minutes: ends 2 minutes after the bid | `place_bid` (migration 0001 and later) | ✅ |
| B3 | Reserve: sale arises only if met | `reserve_met`; status `reserve_not_met`; post-auction offers | ✅ |
| B3 | Both parties are told and receive contact details | Notifications at sale; contact details hidden in messages until the buyer fee is paid (migration 0029) | ✅ |
| B4 | Hold **equal to the buyer fee** that would apply, never more than €3,500 | `holdForBid`: buyer fee **plus a 20% buffer**, max €3,500 (`lib/pricing.ts`) | ⚠️ hold is up to 20% more than the text says. Options: (a) reduce buffer to 0 and re-hold on every raise (more card friction), (b) change the text to "up to 120% of the buyer fee" (needs your legal text). Owner decision |
| B4 | Release hold after the auction for non-winners | Release job (`releaseAuctionHolds`) | ✅ |
| B4 | Capture the hold for the winner immediately | Settlement captures/charges the premium right after the end (`lib/settlement.ts`) | ✅ |
| B4 | New hold if it expires; may cancel bids if we cannot place one | Re-authorisation cron (migration 0044). The code **blocks new bids** when the hold is invalid and keeps existing bids | ⚠️ code is milder than the text; allowed by "may" |
| B5 | Fee 5%, min €350, max €3,500, including VAT **at the rate applicable in the country where the vehicle is located** | The amount shown and charged is the same flat figure. The invoice splits out VAT at the car's country rate (`vatRateFor(car country)`, `lib/invoice/vat.ts`) | ✅ amount; the rates are marked "to be confirmed by the accountant" in `vat.ts` ❓ |
| B5 | Fee shown before each bid | Bid dialog confirm step shows premium and total | ✅ |
| B5 | Due when the auction ends with you as winner, or when you accept a post-auction offer; remains due if you do not complete the purchase | Settlement charges at the end; second chance and post-auction offers each create their own payment | ✅ |
| B6 | Authorise Stripe to place and adjust the hold and charge the fee without further confirmation | Off-session charge; `action_required` state when the bank asks for authentication | ✅ |
| B6 | If the charge fails, pay within **3 days** of our request; account may be restricted | Payment window is `PAYMENT_DUE_HOURS = 72` hours (`lib/settlement-constants.ts`), then `unpaid` and a bidding block | ✅ (72 h = 3 days) |
| B7 | Right of withdrawal waiver: you ask us to start immediately; acknowledgement ends at the end of the auction | `withdrawal acknowledgement` checkbox and trigger (migration 0045), confirmation email | ✅ |
| B8 | Seller may offer to the three highest bidders within 7 days; you may accept or decline; fee on that price; earlier winner's fee is not credited | Post-auction flow (migration 0039, `lib/after-sale.ts`) | ✅ |
| B9 | Contact the seller within 2 days; pay and collect within 14 days | Text only; no reminder or tracking | ❓ unenforced by design (between the parties) |
| B10 | If the seller does not complete the sale, we refund the buyer fee once the facts are confirmed; same for lawful consumer withdrawal and misdescription | Refund is **manual** (admin Payments → refund) | ✅ as a manual process (confirmed decision) |
| B10 | Notify support within 7 days of handover | Report a problem form; no deadline check | ⚠️ not enforced, fine |
| B11 | Cancel bids, void result, suspend, recover fees for manipulation | PR #99 (cancel, void); suspension and recovery manual | ✅ |

### Privacy Policy

| Clause | What the text says | What the code does (file) | |
|---|---|---|---|
| P3 | Selfie comparison relies on explicit consent | Checkbox before Stripe Identity, timestamp `identity_selfie_consent_at` (PR #98) | ✅ |
| P3 | AI helps check documents; a person reviews before a listing is rejected or an account restricted | AI results go to an admin panel; rejection is an admin action | ✅ |
| P3 | Marketing messages | **No marketing messages, newsletters or unsubscribe links exist** | ✅ (nothing sent); add an unsubscribe before any is |
| P4 | Contact details shared after a sale | Hidden until the buyer fee is paid, then shared | ✅ |
| P4 | Providers: hosting, payments, identity, AI, email, analytics | Supabase, Vercel, Stripe, Anthropic, Google Vision, email SMTP provider, Google Analytics (with consent, once the ID is set) | ✅ |
| P5 | Transfers outside the EEA with safeguards | Depends on contracts with Anthropic, Google, Vercel, Stripe | ❓ operational |
| P6 | Account data up to 3 years after closing; accounting records 7 years | Closing clears personal data at once (PR #102), which is shorter than "as a rule up to 3 years"; invoices kept; fraud-rejected listings 12 months; report uploads 12 months after the auction (PR #105) | ✅ (the text allows up to 3 years, the code keeps less) |
| P6 | Archive of completed auctions with usernames and bids | Ended auctions stay public (amounts for signed-in users only) | ✅ |
| P7 | Necessary cookies; analytics only with consent; "Cookie settings"; "Cookie Policy" | PR #100/#101: Google Analytics 4 with consent (script not requested before Accept), Reject and Accept equal, footer "Cookie settings" and "Cookie Policy" (`/cookies`), click-to-load videos | ✅; analytics is off until `NEXT_PUBLIC_GA_MEASUREMENT_ID` is set in Vercel; the Cookie Policy still shows "Last updated: [Date]" |
| P8 | Rights: access, correction, deletion, restriction, objection, portability, withdraw consent; contact privacy@ | Users edit their profile and can close the account themselves (PR #102); access, export, restriction and objection are handled by email (`docs/DATA_REQUESTS.md`) | ⚠️ no self-service export; acceptable if answered within one month |
| P9 | Security | RLS on all tables, admin two-step verification (aal2), private storage for documents | ✅ |
| P10 | 18+ | See T3 | ⚠️ |

## 2. Retention actually applied by the code (Privacy section 6 is generic)

| Data | Kept | Where |
|---|---|---|
| Notifications | 90 days | migration 0009 job |
| Conversations / messages | read-only 30 days after "Sale completed" (else 60 days after payment), then purged | migrations 0026, 0029 |
| Support assistant chats | 90 days | migration 0040 |
| Challenge photos and registration documents | 30 days after the auction ends | migration 0030 purge job |
| Dealer inspection and history report uploads | 12 months after the auction ends; skipped while a dispute is open (PR #105, migration 0052) | daily job `purge-old-reports` |
| Fraud-rejected listings and their files | 12 months after the rejection | migration 0050 |
| Closed account personal data | cleared at closing (PR #102) | `close_account` |
| Bids, invoices | invoices 7 years; bids kept under the anonymous name | |

The Privacy Policy does not mention the support-chat retention or that chat text goes to an AI provider (Anthropic) and photos to Google Vision. "AI services" in section 4 covers it in general terms.

## 3. Things the code does that the texts do not mention

1. Bids of a cancelled bidder are moved to `voided_bids` and kept as an audit record (PR #99); nobody can see them publicly.
2. Messages are masked (phone numbers, emails, links) until the buyer fee is paid; originals are visible to admins on report (T8 says "we may review messages", not that contact details are hidden).
3. Support chat for signed-out visitors uses a 90-day cookie (documented in `docs/COOKIES.md`, not in the Privacy Policy).
4. Second-chance offers (48 h) to other bidders after an unpaid win, with their own payments, and a bidding block for the unpaid buyer (migration 0025). B8 and B10 describe the post-auction sale but not the block or the 72-hour window; B6 mentions only "restrict your account".
5. Admin can set a premium seat by hand with a logged reason (no charge).
6. ~~Voided results show as "withdrawn"~~ Fixed in PR #104: they read "Result void".
7. ~~YouTube embed loads a Google frame on page open~~ Fixed in PR #100: videos load only after "Play video".
8. Chargebacks are recorded (`payment_disputes`, PR #105) and delay the deletion of an auction's report uploads; the Stripe events `charge.dispute.created`, `.updated` and `.closed` must be enabled on the webhook endpoint.

## 4. Recommendations, in the order I would do them

| Priority | Item | Status |
|---|---|---|
| 1 | Hold is buyer fee + 20% (B4) | **Open, owner decision**: (a) exact hold (more card re-holds) or (b) text change to "up to 120% of the buyer fee" |
| 2 | Cookie settings / Cookie Policy (P7) | Done (PRs #100, #101). Left: real date in `content/legal/cookies.md`; set `NEXT_PUBLIC_GA_MEASUREMENT_ID` in Vercel Production |
| 3 | Close my account (T19, P6) | Done (PR #102). Self-service data export is still by email |
| 4 | Off-platform sale (T6) | Open, later: keep the notice for launch; an admin case type reusing the cancellation cases |
| 5 | Pause/extend/restart notices (T13) | Done (PR #104) |
| 6 | Statement of reasons for every restriction (T14) | Done (PR #104) |
| 7 | Business Seller 30-day notice (T14) | Done (PR #104) |
| 8 | Public label for a voided result | Done (PR #104) |
| 9 | Company details, IBAN, VAT rate table | Open, owner: fill the placeholders; accountant confirms `lib/invoice/vat.ts` |
| 10 | Retention of dealer and history report uploads | Done (PR #105): 12 months. Enable the three Stripe dispute events |
| 11 | Privacy Policy gaps (chat retention, Google Vision) | Open, owner (text) |

## 5. What was not checked

- Stripe, Supabase and Vercel dashboard settings (SCA, 7-day authorisation limit, data location).
- Whether emails really go out (SMTP is configured per environment).
- Real-database behaviour beyond the CI e2e suite.
- Legal correctness of the texts themselves; this audit only compares them with the code.
