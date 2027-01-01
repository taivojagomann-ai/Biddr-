# Cookies and similar storage: what the site really uses

Updated on 2026-12-12 (Google Analytics, banner, Cookie Policy page, click-to-load videos). Privacy Policy section 7 says: "We use cookies that are necessary to run the Platform and, with your consent, analytics cookies. You can change your choice at any time through Cookie settings. Details are in our Cookie Policy."

## What is set

| Name / where | Set by | Purpose | Lifetime | Needs consent? |
|---|---|---|---|---|
| `sb-<project>-auth-token` (cookie, maybe split into `.0`, `.1`) | Supabase auth through `middleware.ts` and `lib/supabase/server.ts` | Keeps the member signed in (and the two-step verification state) | Session, refreshed while signed in | No: strictly necessary for a service the member asked for |
| Support assistant visitor cookie (`VISITOR_COOKIE` in `lib/chatbot`, set in `app/api/chat/route.ts`) | Biddr | Lets a signed-out visitor continue a conversation with the assistant and be rate limited (stored as a hash) | 90 days, HttpOnly, SameSite=Lax | Only set when a signed-out visitor sends a message to the assistant, at their request: necessary for that function |
| `localStorage` key per user for the sell form draft (`app/sell/sell-form.tsx`) | Biddr | Saves a half-finished listing on this device | Until the listing is sent or cleared | No: stays on the device, strictly necessary for the draft the member started |
| Stripe (`js.stripe.com`, loaded by `lib/stripe-client.ts` on card and payment steps) | Stripe | Payment and fraud prevention (`__stripe_mid`, `__stripe_sid`) | Stripe's own | No: payment security |
| `biddr_consent` | Biddr (`components/cookies/cookie-consent.tsx`) | Remembers the visitor's cookie choice (`granted`/`denied`); only read by the browser | 12 months | No: needed to remember the choice |
| Google Analytics (`_ga`, `_ga_<ID>`) | Google | Counts visits | Google's own (up to 2 years) | **Yes**: set only after Accept, and only when `NEXT_PUBLIC_GA_MEASUREMENT_ID` is set |
| YouTube (`youtube-nocookie.com`) or Vimeo embed on a listing with a video (the gallery's Video tab: the cold start and the optional repair video) | Google / Vimeo | Plays the seller's video. Loads **only after the visitor presses Play video** on that video (nothing before, also not when the Video tab is opened) | Provider's own | Loaded at the visitor's request |

## Analytics

Google Analytics 4 with Consent Mode v2 (DECISIONS point 26). Without `NEXT_PUBLIC_GA_MEASUREMENT_ID` there is no analytics code, no banner to answer and Cookie settings only says that nothing optional is used. With it: the first visit shows the banner (Reject and Accept equal); consent defaults to denied for all four signals; the Google script is requested only after Accept; Accept grants `analytics_storage` only (advertising stays denied); Reject, or changing to Reject in **Cookie settings** (footer), sends `denied` and deletes the `_ga*` cookies. The choice lasts 12 months and the `_ga*` cookies are set to last 13 months (`cookie_expires`).

## No other tracking

No advertising or marketing scripts or cookies, and no other analytics (Vercel Analytics, Plausible, PostHog and similar are not installed; checked in `package.json`, `app/`, `components/`, `lib/`).

## Open points

1. **The Cookie Policy page (`/cookies`) shows the final text**; replace `[Date]` in its "Last updated" line with the real date before launch.
2. **Set `NEXT_PUBLIC_GA_MEASUREMENT_ID` in Vercel** (Production) when analytics should start; it is a build-time variable, so redeploy after setting it.
3. **Stripe** is loaded on payment steps only; keep it that way and name it in the Cookie Policy.
4. **Vimeo** embeds follow the same click-to-load rule as YouTube.
