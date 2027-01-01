# Open items

Kept in sync: every PR that finishes, adds or changes an item here updates this file in the same PR.
Last updated: 2027-01-01 (listing videos PR).

## Current setup (important)
- There is **no separate production database yet**. biddr.org (Vercel Production, branch `main`) uses the **same Supabase project as staging** (`llvwxllsymnodigglzzp`). The future live database `biddr-prod` has not been created.
- So **"Apply migrations to production" must NOT be run now.** Migrations 0054–0058 are already applied to the shared database through "Apply migrations to staging" (run #4 applied 0058; 0055–0057 were already there).
- Data written on biddr.org today (including Admin → Legal "Publish") lands in the shared database.

## Done
- Supabase Security Advisor re-run: 32 warnings left, all intentional SECURITY DEFINER RPCs plus leaked-password protection (not relevant, sign-in is by one-time code only).
- GitHub Dependabot: 0 open. `npm audit`: 0 vulnerabilities.
- Vercel Preview: `NEXT_PUBLIC_APP_ENV=staging` set.
- Vercel Production: `NEXT_PUBLIC_APP_ENV` removed (set to `production` only when `biddr-prod` and the Stripe live keys are in place). SMTP variables are set in Production and Preview.
- Card hold: buyer fee plus up to 20% margin, never more than €3,500. Final (DECISIONS 5 and 59).
- Releases 8–12 are on `main` (Release 11: Security Advisor, code scanning, Next 15, zod 4; Release 12: Bidding Terms section 4 wording, PR #153). Production was redeployed after Release 11.

## Still open now
- [ ] **Migration 0059 (repair video)** is applied to the shared database with "Apply migrations to staging" once the listing-videos PR is merged (biddr.org uses the same database, so it covers both).
- [ ] **Check biddr.org/test** now that Release 12 is on `main`: the gate, "coming soon" without legal links, no test tools, sign-in, a bid with a test card, admin, PDFs, the assistant, and the new Bidding Terms section 4 (owner).
- [ ] **Admin → Premium seats → Check and fix** on staging (owner).
- [ ] **GitHub code scanning:** now that Release 11 and 12 are on `main`, confirm every fixed alert is closed and list any that are left.
- [ ] **Bidding Terms: publish in Admin → Legal?** Merging the text changes nothing for members. Only "Publish" there (now, or with 15 days' notice and an email) asks members to accept again. Owner's decision; note it writes to the shared database.
- [ ] **Next.js 16:** needs a decision (no advisory depends on it).
- [ ] Real-device checks: iPhone safe areas, Android, final-minute ring, premium-seat texts, PDFs, admin navigation on a phone.

## Before public launch (see the live setup guide; not now)
- [ ] Create `biddr-prod`, apply all migrations (`supabase/production-setup.sql`), run the Security Advisor there.
- [ ] `biddr-prod`: custom SMTP, one-time-code email templates, code length 6 and expiry 600.
- [ ] Vercel Production: switch to the `biddr-prod` Supabase project and the Stripe live keys, `NEXT_PUBLIC_APP_ENV=production`, `PRELAUNCH_COOKIE_SECRET`. The cookie banner and Google Analytics appear only with `NEXT_PUBLIC_APP_ENV=production` **and** `NEXT_PUBLIC_GA_MEASUREMENT_ID` set (redeploy after setting either; DECISIONS 61).
- [ ] Stripe live webhook including the dispute events (`charge.dispute.*`).
- [ ] Real-card test behind `/test`.
- [ ] Cookie Policy date and the legal placeholders filled in; lawyer review.
