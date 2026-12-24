# Environments: staging and production

Biddr runs as two separate sites. They share the same code but nothing else: not the database, not the Stripe mode, not the keys.

| | **Staging** (the test site) | **Production** (the live site) |
|---|---|---|
| Address | https://biddr-alpha.vercel.app | https://biddr.org |
| Git branch | `staging` | `main` |
| Data | test data | real data |
| Stripe | test mode (cards like 4242 4242 4242 4242) | live mode (real money) |
| Supabase project | its own project | its own project |
| Banner | orange "Test environment – payments are not real" on every page | none |
| Search engines | blocked (no index, `robots.txt` disallows everything) | allowed, except private pages |
| Google Analytics | never loaded | loaded after the visitor accepts |
| Demo data panel | available (if `ENABLE_DEMO_DATA=true`) | never available, whatever is set |
| Pre-launch gate | none | optional, on until launch (section 9) |

The site knows which one it is from one setting, `NEXT_PUBLIC_APP_ENV` (`production` or `staging`). If it is missing the site behaves like staging, which is the safe side. The build also **refuses to finish** if the environment and the Stripe keys disagree (a live key on staging, or a test key on production), so the two cannot be mixed up by accident. One exception: while the pre-launch gate is on (`PRELAUNCH_MODE=on` and `PRELAUNCH_PASSWORD` set) production may still carry Stripe **test** keys, because the public only sees the Coming soon page. When you turn the gate off, put the live keys in first (section 8), or the build will refuse.

---

## 1. The everyday workflow

1. Every change is a pull request **into `staging`** (not into `main`).
2. When the pull request is merged, Vercel deploys `staging` to https://biddr-alpha.vercel.app. Test it there with Stripe test cards.
3. If the change needs database changes (a new file in `supabase/migrations`), apply them to **staging first**: GitHub → Actions → **Apply migrations to staging** → Run workflow (section 7).
4. When staging looks right, open one pull request **`staging` → `main`**. Merge it: Vercel deploys production.
5. Apply the same database changes to **production**: Actions → **Apply migrations to production** (run it *before* or right after the merge; new code that needs a new column must not go live first).
6. Check https://biddr.org.

Never apply SQL to production that has not been run on staging first.

---

## 2. Environment variables

Set these in **Vercel → your project → Settings → Environment Variables**. For each variable choose where it applies:
- **Production** = the live site (branch `main`).
- **Preview** = staging (and pull request previews). In Vercel you can limit a Preview variable to the Git branch `staging`.

After changing a variable, redeploy (Deployments → ⋯ → Redeploy). Variables starting with `NEXT_PUBLIC_` are baked in when the site is built, so they only change on a new build.

| Variable | Production | Preview / staging | What it is and where to get it |
|---|---|---|---|
| `NEXT_PUBLIC_APP_ENV` | `production` | `staging` | Tells the site which environment it is. You type it. **Required on both.** |
| `NEXT_PUBLIC_SITE_URL` | `https://biddr.org` | `https://biddr-alpha.vercel.app` | The site's own address (used in emails, share links, previews). You type it, no slash at the end. |
| `NEXT_PUBLIC_SUPABASE_URL` | production project | staging project | Supabase → the project → Project Settings → API → *Project URL*. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | production project | staging project | Same page → *Project API keys* → `anon` `public`. |
| `SUPABASE_SERVICE_ROLE_KEY` | production project | staging project | Same page → `service_role` (secret: never share it, never put it in the browser). |
| `PRELAUNCH_MODE` | `on` until launch day, then `off` (or remove it) | leave out | The pre-launch gate (section 9). You type `on` or `off`. Default off. |
| `PRELAUNCH_PASSWORD` | a password you share with testers | leave out | The password for `/test` (section 9). You make it up; 12+ characters. Only needed while `PRELAUNCH_MODE` is `on`. |
| `CRON_SECRET` | a long random string | a *different* long random string | You make it up (40+ random characters from a password generator). The same value also goes into the Supabase Vault (section 3, step 5). |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | `pk_live_…` | `pk_test_…` | Stripe dashboard → Developers → API keys (switch the *Test mode* toggle for staging). |
| `STRIPE_SECRET_KEY` | `sk_live_…` | `sk_test_…` | Same page → Secret key. |
| `STRIPE_WEBHOOK_SECRET` | `whsec_…` of the **live** webhook | `whsec_…` of the **test** webhook | Stripe → Developers → Webhooks → your endpoint → Signing secret (section 5). |
| `NEXT_PUBLIC_GA_MEASUREMENT_ID` | `G-XXXXXXXXXX` | leave empty | Google Analytics → Admin → Data streams → Measurement ID. (Even if set on staging, the site never loads it there.) |
| `ANTHROPIC_API_KEY` | your key | your key (or a separate one) | console.anthropic.com → API keys. Used for the fake-listing checks. |
| `ANTHROPIC_MODEL` | optional | optional | Leave empty for the default. |
| `GOOGLE_VISION_API_KEY` | your key | your key | Google Cloud Console → APIs & Services → Credentials. Used for the reverse image search. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` | your provider | your provider (use a clearly test sender, e.g. `Biddr test <test@biddr.org>`) | Your email provider (e.g. Resend: `smtp.resend.com`, `465`, `true`, `resend`, the API key). |
| `CHATBOT_ANTHROPIC_API_KEY` | optional | optional | A separate Anthropic key for the Help assistant; empty = `ANTHROPIC_API_KEY` is used. |
| `CHATBOT_MODEL` | optional | optional | Leave empty for the default. |
| `CHATBOT_MONTHLY_BUDGET_EUR` | e.g. `20` | e.g. `5` | The Help assistant's monthly spending limit in euros. |
| `SUPPORT_EMAIL` | `support@biddr.org` | `support@biddr.org` | Shown to signed-out visitors who want a person. |
| `CHATBOT_IP_SALT` | optional | optional | Any random string; empty is fine. |
| `CARVERTICAL_AFFILIATE_A` / `_B` | your values | leave empty | From your carVertical partner account. |
| `ENABLE_DEMO_DATA` | **leave out** | `true` (optional) | Turns on the admin **Demo data** panel. On production it is ignored even if set. |

Not in Vercel, but in **GitHub** (Settings → Secrets and variables → Actions): `SUPABASE_PROD_DB_URL` and `SUPABASE_STAGING_DB_URL`, the database addresses used by the "Apply migrations" buttons (section 7).

Never put a secret (anything with `secret`, `service_role`, `sk_`, `whsec_`, a password) in a file in the repository or in a chat.

---

## 3. Supabase checklist (do this once per environment)

Create **two** Supabase projects, one for staging and one for production. Then, for each:

1. **Database address and migrations.** Add the GitHub secret (section 7.1) and run **Apply migrations to …** from GitHub Actions (section 7.2). This creates every table, security rule, function, storage bucket and scheduled job. For production it creates **no** demo or test data.
2. **Extensions.** Database → Extensions: `pg_cron`, `pg_net` and `vault` must be on (new projects have them on; the migrations also ask for them).
3. **Storage.** Storage → Buckets should now list the buckets the migrations create (`auction-photos`, `inspection-reports`, `inspection-uploads`, `business-uploads` and `receipts`). Nothing to do unless one is missing: then run the migrations again.
4. **Authentication → URL Configuration.**
   - Production project: *Site URL* `https://biddr.org`; *Redirect URLs*: `https://biddr.org/auth/callback`.
   - Staging project: *Site URL* `https://biddr-alpha.vercel.app`; *Redirect URLs*: `https://biddr-alpha.vercel.app/auth/callback`, `https://*-<your-vercel-team>.vercel.app/auth/callback` (previews) and `http://localhost:3000/auth/callback` (local).
5. **Scheduled jobs: the two settings.** The jobs (closing auctions, payments, emails, clean-ups) call the site's `/api/...` routes. They read the site address and the `CRON_SECRET` from the Supabase **Vault**, set once per project. In the project's SQL Editor run (edit the two values):

   ```sql
   select vault.create_secret('https://biddr.org', 'biddr_site_url', 'The address of this Biddr site');
   select vault.create_secret('PUT-THE-CRON_SECRET-HERE', 'biddr_cron_secret', 'Bearer secret for the scheduled jobs');
   ```

   Production: `https://biddr.org` and the production `CRON_SECRET`. Staging: `https://biddr-alpha.vercel.app` and the staging `CRON_SECRET`. Until both exist the jobs do nothing. The same two lines are at the top of `supabase/production-setup.sql`. To change a value later, edit it under Project Settings → Vault.
6. **Sign-in emails: SMTP, templates and code settings.** Members sign in with a 6-digit code sent by email, no link (DECISIONS.md point 37). Do these steps in **each** project (staging and production). Supabase only lets you edit email templates once custom SMTP is on.
   1. **Enable custom SMTP.** Authentication → Emails → SMTP Settings → switch on *Enable custom SMTP*. *Sender email*: an address on your verified domain (for example `hello@biddr.org`). *Sender name*: `Biddr`. *Host*, *Port*, *Username*, *Password*: the values from your email provider (the same provider as `SMTP_*` in section 2). Save. Then Authentication → Rate Limits: raise *emails per hour* to a number you are comfortable with (the built-in mailer only allows a few).
   2. **Paste the two templates.** Authentication → Emails → Templates. For **Magic Link** and for **Confirm signup**: set *Subject* to `Your Biddr sign-in code`, and replace the *Message body* with the whole content of `docs/email-templates/magic-link.html` (Magic Link) and `docs/email-templates/confirm-signup.html` (Confirm signup). Save each. Both are needed: an existing member gets the Magic Link email, a first-time sign-in gets the Confirm signup email. The code in the email is `{{ .Token }}`; there is no link on purpose.
   3. **Code length and lifetime.** Authentication → Sign In / Providers → Email (older dashboards: Authentication → Providers → Email): *Email OTP Length* = `6` and *Email OTP Expiration* = `600` (seconds, so 10 minutes). Save. The sign-in page and the email both say "10 minutes".
   4. **Test.** On the site, sign in with an email address you control: the email has a large code, no link, and the line "This code expires in 10 minutes." Do it once with an address that has never signed in (Confirm signup template) and once with an existing one (Magic Link template).

   The order of deploying the site and pasting the templates does not matter: the sign-in page always has the code field, and a leftover link in an old template still works until it expires.
7. **Make a user admin.** The person signs in once (this creates their profile). Then in the SQL Editor:

   ```sql
   update public.profiles
      set role = 'admin'
    where id = (select id from auth.users where email = 'name@example.com');
   ```

   Admins then set up a two-step verification (authenticator app) the first time they open `/admin`.
8. **Staging only: test data.** Optional: `supabase/seed-staging.sql` (a test business seller) and the admin **Demo data** panel (needs `ENABLE_DEMO_DATA=true`). **Never run `seed-staging.sql` on production** (it stops itself if it finds the live address in the Vault, but do not rely on that).

---

## 4. Google sign-in

Google Cloud Console → APIs & Services → Credentials → your OAuth client (type *Web application*): under *Authorised redirect URIs* add the Supabase callback of **each** Supabase project:

- `https://<production-project-ref>.supabase.co/auth/v1/callback`
- `https://<staging-project-ref>.supabase.co/auth/v1/callback`

(The project reference is in each Supabase project's URL.) Then in each Supabase project: Authentication → Providers → Google → turn it on and paste the client ID and secret. You can use one Google client for both, or two separate ones.

---

## 5. Stripe checklist

**Production (live mode):**
1. Activate the Stripe account for live payments (company details, bank account). Turn on **Stripe Identity** for live mode too.
2. Developers → API keys (live): copy the publishable and secret keys into Vercel **Production** (`NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, `STRIPE_SECRET_KEY`).
3. Developers → Webhooks → *Add endpoint*: `https://biddr.org/api/stripe/webhook`, and select these events:
   - `payment_intent.amount_capturable_updated`, `payment_intent.canceled`, `payment_intent.payment_failed`, `payment_intent.succeeded`
   - `charge.refunded`
   - `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`
   - `identity.verification_session.processing`, `identity.verification_session.requires_input`, `identity.verification_session.canceled`, `identity.verification_session.verified`
4. Open the endpoint → Signing secret → copy `whsec_…` into Vercel **Production** as `STRIPE_WEBHOOK_SECRET`. Redeploy.

**Staging (test mode):** the same, with the *Test mode* switch on in Stripe, the test keys, and the endpoint `https://biddr-alpha.vercel.app/api/stripe/webhook`; its signing secret goes into the **Preview** (staging) `STRIPE_WEBHOOK_SECRET`.

If the keys and `NEXT_PUBLIC_APP_ENV` disagree, the Vercel build fails with a message saying which one is wrong. That is on purpose.

---

## 6. Vercel checklist

1. **Production branch.** Settings → Git → *Production Branch* = `main`.
2. **Domains.** Settings → Domains:
   - add `biddr.org` (and `www.biddr.org` redirecting to it) → assigned to the **Production** environment (branch `main`);
   - add `biddr-alpha.vercel.app` → *Git Branch* = `staging` (it then always shows the latest `staging`).
3. **Environment variables:** section 2, with the right scope per variable.
4. After the first deploys, open both sites: staging must show the orange banner and production must not.

---

## 7. Applying database changes with GitHub (no tools to install)

The two buttons run `supabase db push`, which applies every migration that the database has not had yet. Migrations are safe to run more than once, so nothing is damaged if one is repeated. The database address is never printed in the logs.

### 7.1 One-time: store the database address as a GitHub secret

1. In Supabase open the project (staging, then production) and click **Connect** at the top.
2. Choose **Session pooler** and copy the connection string. It looks like `postgresql://postgres.<project-ref>:[YOUR-PASSWORD]@aws-0-<region>.pooler.supabase.com:5432/postgres`. (Use the pooler, not "Direct connection": GitHub's computers cannot reach the direct one.)
3. Replace `[YOUR-PASSWORD]` with the project's database password (Project Settings → Database → *Reset database password* if you do not have it). If the password has special characters such as `@`, `#` or `/`, replace them with their `%` codes (`@` = `%40`, `#` = `%23`, `/` = `%2F`) or choose a password of only letters and digits.
4. In GitHub open the repository → **Settings → Secrets and variables → Actions → New repository secret**.
   - Name `SUPABASE_STAGING_DB_URL` with the staging string, and
   - name `SUPABASE_PROD_DB_URL` with the production string.

### 7.2 Each time: run the button

1. GitHub → **Actions** → *Apply migrations to staging* (or *… to production*) → **Run workflow**.
2. *Use workflow from*: `staging` for staging (production only runs from `main`).
3. Tick **dry run** the first time to see what would be applied, then run again without it.
4. Type `staging` (or `production`) in the confirm box and press the green button.

The first run on a database that was set up by hand earlier (before this workflow existed) goes through all migrations once; they are idempotent, so that is safe, just slower.

### 7.3 Alternative for a brand-new production project

`supabase/production-setup.sql` builds the whole schema in one go for an empty project: edit the two values in STEP 1 at the top (the site address and the `CRON_SECRET`), then paste the whole file into the SQL Editor. It is generated from the migrations (`npm run build:setup-sql`); GitHub checks that it is up to date on every pull request.

---

## 8. Before the first real payment

- Stripe is live, the live webhook works, and the keys are in Vercel **Production**.
- The company details and bank account in `lib/company.ts` are the real ones (they are placeholders in the repository until you fill them in).
- Production has no demo data: the admin **Demo data** page says it is turned off on the live site.
- SMTP works and the sign-in emails are the code-only templates (section 3, step 6): sign in with a real email address on https://biddr.org.
- The two Vault settings exist in the production project, and an admin account has two-step verification.

---

## 9. The pre-launch gate (production only)

Before the public launch, production can be closed so that only people who know a password can see the site. Staging has no gate.

**Switch it on** (Vercel → Settings → Environment Variables, scope **Production** only):
- `PRELAUNCH_MODE` = `on`
- `PRELAUNCH_PASSWORD` = the password you will give to testers

Then redeploy. (These two are not needed on staging: leave them out there.)

**What visitors see while it is on**
- Without access, https://biddr.org shows only a **Coming soon** page with a **launch list** form (DECISIONS.md point 44). Every other address sends them back to it (a 302 redirect).
- The launch list: each address is saved in the `launch_signups` table (migration 0055) and one email "New launch list signup" goes to hello@biddr.org through the site's SMTP settings (`SMTP_HOST`, `EMAIL_FROM`; if they are not set the address is still saved, only the email is skipped). Nothing is sent to the visitor. To see the list: Supabase → Table Editor → `launch_signups`. No new environment variable.
- Still open to everyone: `/test` (the password page), the launch list form's route, Stripe's webhook, the scheduled jobs, Supabase sign-in callbacks, `robots.txt`, the favicon and the images and files the pages use.
- Search engines are kept out: `robots.txt` disallows everything and every page says noindex. Google Analytics loads only for the public, after they press Accept on the cookie choice (DECISIONS.md point 42); people with the preview cookie are never counted.

**How a tester gets in:** open https://biddr.org/test, type the password and press **Continue**. They get a cookie that lasts 30 days, then see the real site. The site's footer then has a **Leave preview** link that removes the cookie. Admins use `/test` first and then sign in as usual. Wrong tries are limited to 10 per visitor per hour.

**Changing the password** (edit `PRELAUNCH_PASSWORD` and redeploy) ends everyone's access: they have to enter the new one.

**On launch day:** set `PRELAUNCH_MODE` to `off` (or delete it) and redeploy. The gate is gone and `PRELAUNCH_PASSWORD` can be deleted. Do the checks in section 8 first.

If `PRELAUNCH_MODE` is `on` but `PRELAUNCH_PASSWORD` is missing, nobody can get in (the site stays on Coming soon).

The wrong-password counter is stored in the database (migration `0054_prelaunch_attempts.sql`): run **Apply migrations to production** (section 7) before switching the gate on.

---

## 10. The scheduled jobs return 401

The jobs (pg_cron → `call_app_job()` → `GET <site address>/api/...` with the header `Authorization: Bearer <secret>`) are refused with HTTP 401 when the secret the database sends differs from the `CRON_SECRET` the deployed site has. Check, in this order:

1. **Who answered?** In the Supabase SQL Editor: `select id, status_code, left(content, 80) as body, headers->>'x-matched-path' as matched, created from net._http_response order by created desc limit 10;`. Our own refusal has the body `Unauthorized` and a `matched` path like `/api/stripe/release`. A Vercel refusal (Deployment Protection) is an HTML page, and a 30x means the address redirects.
2. **What does the site say?** Vercel → the deployment → Logs: a line `cron 401 on /api/...: <reason>` says which check failed: `CRON_SECRET is not set in this deployment's environment` (the variable is not in that deployment's scope or branch: for staging it must be set for Preview, branch `staging`, and the staging branch redeployed after the change), `no Authorization header`, or `the Bearer token does not match CRON_SECRET (token N characters, CRON_SECRET M characters)` (two different values, or different lengths from a stray character). The secret itself is never logged.
3. **What does the Vault hold?** `select name, length(decrypted_secret) as characters, decrypted_secret = btrim(decrypted_secret) as no_stray_whitespace from vault.decrypted_secrets where name in ('biddr_site_url', 'biddr_cron_secret');` The characters of `biddr_cron_secret` must equal the number in the log line, and `biddr_site_url` must be the exact address with no path and no redirect (no `www.`, `https://`).
4. **Fix the side that is wrong**, then wait for the next run (5 minutes). To change the Vault value: `select vault.update_secret((select id from vault.secrets where name = 'biddr_cron_secret'), 'THE-VALUE-FROM-VERCEL');`.

A space or line break pasted along with the secret does not matter any more: the site trims both sides before comparing.
