import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LocalDateTime } from "@/components/local-date-time";
import { requireAdmin } from "@/lib/admin";
import { BusinessStatusLine } from "@/components/business-status";
import { BUSINESS_COLUMNS, registerLink, type BusinessProfile } from "@/lib/business";
import { COUNTRY_NAMES } from "@/lib/countries";
import { BusinessDecision } from "./business-panel";
import { LiftBlock } from "./lift-block";

export const metadata: Metadata = { title: "Users" };
export const dynamic = "force-dynamic";

type Blocked = { id: string; username: string | null; full_name: string | null; bidding_blocked_at: string; bidding_block_reason: string | null };

/** Members blocked from bidding (a buyer's premium not paid in time), and lifting the block. */
export default async function AdminUsersPage() {
  const ctx = await requireAdmin();
  if (!ctx) notFound();
  const { data } = await ctx.db
    .from("profiles")
    .select("id, username, full_name, bidding_blocked_at, bidding_block_reason")
    .not("bidding_blocked_at", "is", null)
    .order("bidding_blocked_at", { ascending: false })
    .limit(200)
    .returns<Blocked[]>();
  const rows = data ?? [];
  // Live auctions they're leading: their existing bids still stand, so an admin may want to act.
  const leading = new Map<string, { id: string; title: string }[]>();
  if (rows.length) {
    const { data: live } = await ctx.db
      .from("auctions")
      .select("id, title, leading_bidder_id")
      .eq("status", "live")
      .in("leading_bidder_id", rows.map((r) => r.id))
      .returns<{ id: string; title: string; leading_bidder_id: string }[]>();
    for (const a of live ?? []) leading.set(a.leading_bidder_id, [...(leading.get(a.leading_bidder_id) ?? []), a]);
  }

  const { data: sellingData } = await ctx.db
    .from("profiles")
    .select("id, username, full_name, selling_blocked_at, selling_block_reason")
    .not("selling_blocked_at", "is", null)
    .order("selling_blocked_at", { ascending: false })
    .limit(200)
    .returns<{ id: string; username: string | null; full_name: string | null; selling_blocked_at: string; selling_block_reason: string | null }[]>();
  const sellers = sellingData ?? [];
  const { data: messagingData } = await ctx.db
    .from("profiles")
    .select("id, username, full_name, messaging_blocked_at, messaging_block_reason")
    .not("messaging_blocked_at", "is", null)
    .order("messaging_blocked_at", { ascending: false })
    .limit(200)
    .returns<{ id: string; username: string | null; full_name: string | null; messaging_blocked_at: string; messaging_block_reason: string | null }[]>();
  const messagers = messagingData ?? [];

  // Business profiles (0043): waiting for a check first, then the rest. Private fields are read with the service role, admins only.
  const { data: businessData } = await ctx.db
    .from("business_profiles")
    .select(BUSINESS_COLUMNS)
    .order("submitted_at", { ascending: false })
    .limit(200)
    .returns<BusinessProfile[]>();
  const businesses = [...(businessData ?? [])].sort((a, b) => Number(b.status === "not_checked") - Number(a.status === "not_checked"));
  const businessUsers = new Map<string, { username: string | null; full_name: string | null; identity_status: string | null; identity_verified_name: string | null }>();
  if (businesses.length) {
    const { data: people } = await ctx.db
      .from("profiles")
      .select("id, username, full_name, identity_status, identity_verified_name")
      .in("id", businesses.map((b) => b.user_id))
      .returns<{ id: string; username: string | null; full_name: string | null; identity_status: string | null; identity_verified_name: string | null }[]>();
    for (const p of people ?? []) businessUsers.set(p.id, p);
  }

  return (
    <main className="container max-w-4xl py-8 sm:py-12">
      <Link href="/admin" className="text-sm text-mute hover:text-chalk">
        ← All auctions
      </Link>
      <h1 className="mt-4 font-wide text-3xl font-extrabold tracking-tight">Users</h1>
      <p className="mt-1 text-sm text-mute">
        Members blocked from bidding (a buyer&apos;s premium not paid in time, or after a report), from selling or from
        messaging (after a report). Only an admin can lift a block.
      </p>
      <h2 id="business" className="mt-8 text-lg font-bold">Business profiles ({businesses.length})</h2>
      {businesses.length === 0 ? (
        <p className="mt-3 text-sm text-mute">No business has set up a profile yet.</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {businesses.map((b) => {
            const person = businessUsers.get(b.user_id);
            const link = registerLink(b.country, b.registry_code);
            return (
              <li key={b.user_id} id={`business-${b.user_id}`} className="rounded-lg border border-line bg-panel p-4">
                <article aria-labelledby={`business-h-${b.user_id}`}>
                  <h3 id={`business-h-${b.user_id}`} className="font-bold">
                    {b.company_name}
                    <span className="ml-2 font-normal text-mute">({person?.username ?? "Member"})</span>
                  </h3>
                  <p className="mt-1 text-sm">
                    <BusinessStatusLine status={b.status} />
                    {(b.status === "needs_changes" || b.status === "suspended" || b.status === "terminated") && b.status_reason ? <span className="ml-2">{b.status_reason}</span> : null}
                  </p>
                  <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
                    <div>
                      <dt className="text-mute">Registry code</dt>
                      <dd className="font-semibold">
                        {b.registry_code} ({COUNTRY_NAMES[b.country as keyof typeof COUNTRY_NAMES] ?? b.country})
                      </dd>
                      <dd>
                        <a href={link.href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 hover:text-signal">
                          Search in the {link.label}
                          <span className="sr-only"> (opens in a new tab)</span>
                        </a>
                      </dd>
                    </div>
                    <div>
                      <dt className="text-mute">Stripe-verified name</dt>
                      <dd className="font-semibold">
                        {person?.identity_status === "verified" ? (person.identity_verified_name ?? "Verified, no name returned") : "Not verified yet"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-mute">Address</dt>
                      <dd className="whitespace-pre-line">{b.address}</dd>
                    </div>
                    <div>
                      <dt className="text-mute">Contact</dt>
                      <dd>
                        {b.email}
                        <br />
                        {b.phone}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-mute">VAT number</dt>
                      <dd data-vat-status={b.vat_status ?? ""}>
                        {b.vat_number ? (
                          <>
                            {b.vat_number}: {b.vat_status === "valid" ? "valid in VIES" : b.vat_status === "invalid" ? "not found in VIES" : "VIES unavailable when saved"}
                            {b.vat_name ? <span className="block text-mute">VIES name: {b.vat_name}</span> : null}
                            {b.vat_checked_at ? (
                              <span className="block text-xs text-mute">
                                Checked <LocalDateTime iso={b.vat_checked_at} />
                              </span>
                            ) : null}
                          </>
                        ) : (
                          "None"
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-mute">Authorisation</dt>
                      <dd>
                        {b.authorisation_path ? (
                          <a href={`/api/admin/business-file?user=${b.user_id}`} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 hover:text-signal">
                            Open the file
                            <span className="sr-only"> (opens in a new tab)</span>
                          </a>
                        ) : (
                          "None uploaded"
                        )}
                      </dd>
                    </div>
                  </dl>
                  <BusinessDecision userId={b.user_id} company={b.company_name} initial={b.checklist ?? {}} status={b.status} terminatesAt={b.terminates_at} />
                </article>
              </li>
            );
          })}
        </ul>
      )}
      <h2 className="mt-10 text-lg font-bold">Blocked from bidding ({rows.length})</h2>
      {rows.length === 0 ? (
        <p className="mt-3 text-sm text-mute">Nobody is blocked.</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {rows.map((r) => {
            const name = r.username ?? r.full_name ?? "Member";
            const lead = leading.get(r.id) ?? [];
            return (
              <li key={r.id} className="rounded-lg border border-line bg-panel p-4">
                <article aria-labelledby={`user-${r.id}`}>
                  <h3 id={`user-${r.id}`} className="font-bold">
                    {name}
                    {r.full_name && r.username ? <span className="ml-2 font-normal text-mute">({r.full_name})</span> : null}
                  </h3>
                  <p className="mt-1 text-sm">{r.bidding_block_reason ?? "Blocked from bidding."}</p>
                  <p className="mt-1 text-xs text-mute">
                    Blocked <LocalDateTime iso={r.bidding_blocked_at} />
                  </p>
                  {lead.length ? (
                    <p className="mt-2 text-sm text-signal">
                      Still the high bidder on:{" "}
                      {lead.map((a, i) => (
                        <span key={a.id}>
                          {i ? ", " : ""}
                          <Link href={`/admin/auctions/${a.id}`} className="underline underline-offset-4">
                            {a.title}
                          </Link>
                        </span>
                      ))}
                    </p>
                  ) : null}
                  <div className="mt-3">
                    <LiftBlock userId={r.id} name={name} />
                  </div>
                </article>
              </li>
            );
          })}
        </ul>
      )}
      <h2 className="mt-10 text-lg font-bold">Blocked from selling ({sellers.length})</h2>
      {sellers.length === 0 ? (
        <p className="mt-3 text-sm text-mute">Nobody is blocked from selling.</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {sellers.map((r) => {
            const name = r.username ?? r.full_name ?? "Member";
            return (
              <li key={r.id} className="rounded-lg border border-line bg-panel p-4">
                <article aria-labelledby={`seller-${r.id}`}>
                  <h3 id={`seller-${r.id}`} className="font-bold">
                    {name} (selling)
                  </h3>
                  <p className="mt-1 text-sm">{r.selling_block_reason ?? "Blocked from selling."}</p>
                  <p className="mt-1 text-xs text-mute">
                    Blocked <LocalDateTime iso={r.selling_blocked_at} />
                  </p>
                  <div className="mt-3">
                    <LiftBlock userId={r.id} name={name} kind="selling" />
                  </div>
                </article>
              </li>
            );
          })}
        </ul>
      )}
      <h2 className="mt-10 text-lg font-bold">Blocked from messaging ({messagers.length})</h2>
      {messagers.length === 0 ? (
        <p className="mt-3 text-sm text-mute">Nobody is blocked from messaging.</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {messagers.map((r) => {
            const name = r.username ?? r.full_name ?? "Member";
            return (
              <li key={r.id} className="rounded-lg border border-line bg-panel p-4">
                <article aria-labelledby={`messaging-${r.id}`}>
                  <h3 id={`messaging-${r.id}`} className="font-bold">
                    {name} (messaging)
                  </h3>
                  <p className="mt-1 text-sm">{r.messaging_block_reason ?? "Blocked from messaging."}</p>
                  <p className="mt-1 text-xs text-mute">
                    Blocked <LocalDateTime iso={r.messaging_blocked_at} />
                  </p>
                  <div className="mt-3">
                    <LiftBlock userId={r.id} name={name} kind="messaging" />
                  </div>
                </article>
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
