import type { Metadata } from "next";
import { LocalDateTime } from "@/components/local-date-time";
import { redirect } from "next/navigation";
import { loginPath } from "@/lib/login";
import { isProfileComplete } from "@/lib/profile";
import { safeNext } from "@/lib/redirect";
import { getAdminSupabase, getServerSupabase } from "@/lib/supabase/server";
import type { Country } from "@/lib/types";
import { BusinessStatusBlock } from "@/components/business-status";
import { IdentityPanel } from "@/components/identity-panel";
import { IDENTITY_COLUMNS, syncIdentityOnReturn, type IdentityRow } from "@/lib/identity";
import { SetupForm } from "./setup-form";
import { BusinessForm } from "./business-form";
import { getBusinessProfile } from "@/lib/business-profile";
import { hasAcceptedTerms } from "@/lib/legal";
import { CloseAccount } from "./close-account";
import { closureBlockers } from "@/lib/account-closure";

export const metadata: Metadata = { title: "Your profile" };
export const dynamic = "force-dynamic";

type OwnProfile = {
  full_name: string | null;
  username: string | null;
  country: Country | null;
  phone: string | null;
};

type TermsStatus = { bidding_terms_version: string | null; bidding_terms_accepted_at: string | null };


export default async function AccountSetupPage(
  props: { searchParams: Promise<{ next?: string | string[]; identity?: string }> }
) {
  const searchParams = await props.searchParams;
  const next = safeNext(searchParams.next);
  const supabase = getServerSupabase();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(loginPath(`/account/setup${next === "/" ? "" : `?next=${encodeURIComponent(next)}`}`));

  // full_name and phone are not readable through column grants, so read them with the
  // service role, strictly limited to the signed-in user's own row. Only these plain
  // values reach the client component, never the client or its key.
  const { data: profile } = await getAdminSupabase()
    .from("profiles")
    .select("full_name, username, country, phone")
    .eq("id", user.id)
    .maybeSingle<OwnProfile>();

  const isNew = !isProfileComplete(profile);

  // Identity (Stripe Identity): back from Stripe's page, read its state first.
  if (searchParams.identity === "return") await syncIdentityOnReturn(getAdminSupabase(), user.id);
  const { data: identity } = await getAdminSupabase().from("profiles").select(IDENTITY_COLUMNS).eq("id", user.id).maybeSingle<IdentityRow>();

  const business = isNew ? null : await getBusinessProfile(user.id);
  const needsLegal = !(await hasAcceptedTerms(supabase, user.id));
  // The list is only advice: close_account() checks again in the same transaction that closes.
  const blockers = isNew ? [] : await closureBlockers(getAdminSupabase(), user.id).catch(() => []);

  // Read separately, so the profile form still works if 0008 hasn't been run yet.
  const [{ data: terms }, { data: currentVersion }] = await Promise.all([
    getAdminSupabase()
      .from("profiles")
      .select("bidding_terms_version, bidding_terms_accepted_at, bidding_blocked_at, bidding_block_reason")
      .eq("id", user.id)
      .maybeSingle<TermsStatus & { bidding_blocked_at?: string | null; bidding_block_reason?: string | null }>(),
    supabase.rpc("current_bidding_terms_version"),
  ]);
  const acceptedCurrent = Boolean(
    terms?.bidding_terms_accepted_at && terms.bidding_terms_version && terms.bidding_terms_version === currentVersion,
  );

  return (
    <main className="container flex justify-center py-12 sm:py-20">
      <div className="w-full max-w-md">
        <h1 className="font-wide text-3xl font-extrabold tracking-tight">
          {isNew ? "Finish your profile" : "Your profile"}
        </h1>
        <p className="mt-3 text-sm text-mute">
          {isNew
            ? "A few details before you bid, comment or list a car. Only your username and country are shown publicly."
            : "Only your username and country are shown publicly."}
        </p>
        {terms?.bidding_blocked_at ? (
          <section aria-labelledby="blocked-heading" className="mt-6 rounded-lg border border-signal/50 bg-signal/10 p-4 text-sm">
            <h2 id="blocked-heading" className="font-bold">
              Your bidding is blocked
            </h2>
            <p className="mt-1">
              {terms.bidding_block_reason ?? "A buyer's premium wasn't paid in time."} You can&apos;t bid until Biddr lifts the
              block. Contact us if you think this is a mistake.
            </p>
          </section>
        ) : null}
        {user.email ? (
          <section aria-labelledby="account-email-heading" className="mt-8 space-y-1.5">
            <h2 id="account-email-heading" className="text-sm font-semibold">
              Email
            </h2>
            <p data-account-email="" className="break-all rounded-md border border-line bg-asphalt/50 px-3 py-2 text-sm">
              {user.email}
            </p>
            <p className="text-xs text-mute">
              Private. You sign in with this address, and Biddr&apos;s emails about your sales and purchases go here.
            </p>
          </section>
        ) : null}
        <SetupForm
          isNew={isNew}
          needsLegal={needsLegal}
          next={next}
          defaults={{
            username: profile?.username ?? "",
            full_name: profile?.full_name ?? "",
            country: profile?.country ?? "",
            phone: profile?.phone ?? "",
          }}
        />

        {isNew ? null : (
          <section aria-labelledby="identity-heading" className="mt-10 border-t border-line pt-6">
            <h2 id="identity-heading" className="text-sm font-semibold">
              Identity
            </h2>
            <div className="mt-2">
              <IdentityPanel
                me={identity ?? null}
                returnTo="/account/setup"
                intro="Sellers verify their identity once, with Stripe. You can do it now, or when Biddr approves your first listing."
              />
            </div>
          </section>
        )}

        {isNew ? null : (
          <section id="business" aria-labelledby="business-heading" className="mt-10 border-t border-line pt-6">
            <h2 id="business-heading" className="text-sm font-semibold">
              I sell as a business
            </h2>
            <p className="mt-1 text-sm text-mute">
              Car restorers and dealers sell on Biddr with a business profile, filled in once. Buyers on Biddr are always private persons.
            </p>
            {business ? (
              <div className="mt-3">
                <BusinessStatusBlock status={business.status} company={business.company_name} checkedAt={business.checked_at} reason={business.status_reason} terminatesAt={business.terminates_at} />
              </div>
            ) : null}
            <details open={Boolean(business)} className="mt-3">
              <summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold underline underline-offset-4">
                {business ? "Business profile" : "Set up a business profile"}
              </summary>
              <BusinessForm
                userId={user.id}
                exists={Boolean(business)}
                defaults={{
                  company_name: business?.company_name ?? "",
                  registry_code: business?.registry_code ?? "",
                  country: business?.country ?? profile?.country ?? "",
                  address: business?.address ?? "",
                  email: business?.email ?? user.email ?? "",
                  phone: business?.phone ?? "",
                  vat_number: business?.vat_number ?? "",
                  vat_status: business?.vat_status ?? null,
                  vat_name: business?.vat_name ?? null,
                  vat_checked_at: business?.vat_checked_at ?? null,
                  euLawConfirmed: Boolean(business?.eu_law_confirmed_at),
                  consumerConfirmedAt: business?.consumer_notice_confirmed_at ?? null,
                  authorisationName: business?.authorisation_path ? "Authorisation uploaded" : null,
                }}
              />
            </details>
          </section>
        )}

        <section aria-labelledby="terms-status-heading" className="mt-10 border-t border-line pt-6">
          <h2 id="terms-status-heading" className="text-sm font-semibold">
            Bidding terms
          </h2>
          <p className="mt-1 text-sm text-mute">
            {acceptedCurrent && terms?.bidding_terms_accepted_at ? (
              <>
                Bidding terms accepted on <LocalDateTime iso={terms.bidding_terms_accepted_at} dateOnly />.
              </>
            ) : terms?.bidding_terms_accepted_at ? (
              <>
                Not yet accepted: the terms have changed since you accepted them.
                You&apos;ll be asked again before your next bid.
              </>
            ) : (
              <>Not yet accepted. You&apos;ll be asked before your first bid.</>
            )}{" "}
            <a href="/terms/bidding" className="text-chalk underline underline-offset-4 hover:text-signal">
              Read the bidding terms
            </a>
          </p>
        </section>

        {isNew || !profile?.username ? null : <CloseAccount username={profile.username} blockers={blockers} />}
      </div>
    </main>
  );
}
