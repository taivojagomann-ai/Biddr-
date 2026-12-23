# Sign-in email templates (Supabase hosted projects)

Biddr signs members in with a 6-digit code sent by email: no link (DECISIONS.md point 37). Paste these into **each**
Supabase project (staging and production): Authentication → Emails → Templates (steps in docs/ENVIRONMENTS.md, section 3).

| Supabase template | Subject | Body (paste the whole file) |
| --- | --- | --- |
| **Magic Link** | `Your Biddr sign-in code` | [`magic-link.html`](magic-link.html) |
| **Confirm signup** | `Your Biddr sign-in code` | [`confirm-signup.html`](confirm-signup.html) |

Both must be changed: an existing member gets the Magic Link email, and a first-time sign-in (which creates the
account) gets the Confirm signup email.

The code is `{{ .Token }}`. The templates deliberately contain no `{{ .ConfirmationURL }}`: a link only works in the
browser where it was requested, and mail scanners can use it up before the member does. The local test stack uses
the same HTML (`supabase/templates/`).
