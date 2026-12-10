# Cookies and similar storage: what the site really uses

Checked against the code on 2026-12-10. Privacy Policy section 7 says: "We use cookies that are necessary to run the Platform and, with your consent, analytics cookies. You can change your choice at any time through Cookie settings. Details are in our Cookie Policy."

## What is set

| Name / where | Set by | Purpose | Lifetime | Needs consent? |
|---|---|---|---|---|
| `sb-<project>-auth-token` (cookie, maybe split into `.0`, `.1`) | Supabase auth through `middleware.ts` and `lib/supabase/server.ts` | Keeps the member signed in (and the two-step verification state) | Session, refreshed while signed in | No: strictly necessary for a service the member asked for |
| Support assistant visitor cookie (`VISITOR_COOKIE` in `lib/chatbot`, set in `app/api/chat/route.ts`) | Biddr | Lets a signed-out visitor continue a conversation with the assistant and be rate limited (stored as a hash) | 90 days, HttpOnly, SameSite=Lax | Only set when a signed-out visitor sends a message to the assistant, at their request: necessary for that function |
| `localStorage` key per user for the sell form draft (`app/sell/sell-form.tsx`) | Biddr | Saves a half-finished listing on this device | Until the listing is sent or cleared | No: stays on the device, strictly necessary for the draft the member started |
| Stripe (`js.stripe.com`, loaded by `lib/stripe-client.ts` on card and payment steps) | Stripe | Payment and fraud prevention (`__stripe_mid`, `__stripe_sid`) | Stripe's own | No: payment security |
| YouTube (`youtube-nocookie.com` embed on a listing with a video) | Google | Plays the seller's video; cookies are set only once the video is played | Google's own | Third-party content: see "Open points" |

## What is NOT used

No analytics, advertising or marketing scripts or cookies: there is no Google Analytics, no Vercel Analytics or Speed Insights, no Plausible, PostHog or similar (checked in `package.json` and all of `app/`, `components/`, `lib/`). So there is nothing that needs a consent banner today.

## Open points (the Privacy Policy and the code differ)

1. **"Cookie settings" and "Cookie Policy" do not exist on the site.** The Privacy Policy points to both. With no optional cookies, a settings page would have nothing to switch. Options: (a) add a Cookie Policy page and a "Cookie settings" link in the footer that lists the cookies above and says there are no optional ones; (b) change the Privacy Policy sentence. Option (a) needs new legal text from you. **Not done in this PR.**
2. **"With your consent, analytics cookies"**: true only if analytics are added later. When they are, they must load only after a consent choice, and "Cookie settings" must be able to withdraw it.
3. **YouTube embeds** load a Google frame as soon as a listing page with a video opens. `youtube-nocookie.com` avoids cookies until the video is played, but Google still gets the visitor's IP address. Consider loading the frame only after a click ("Play video") and naming Google in the Cookie Policy.
4. **Stripe** is loaded on payment steps only; keep it that way and name it in the Cookie Policy.
