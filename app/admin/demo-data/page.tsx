import type { Metadata } from "next";
import { AdminPageHeading } from "@/components/admin/page-heading";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/admin";
import { isDemoDataEnabled } from "@/lib/demo/config";
import { countDemoAuctions } from "@/lib/demo/seed";
import { DemoDataPanel } from "../demo-data-panel";

export const metadata: Metadata = { title: "Demo data" };
export const dynamic = "force-dynamic";
// Loading demo data uploads ~75 files; give the server action time to finish.
export const maxDuration = 60;

export default async function AdminDemoDataPage() {
  const ctx = await requireAdmin();
  if (!ctx) notFound();
  const enabled = isDemoDataEnabled();
  const demoAuctions = enabled ? await countDemoAuctions(ctx.db) : 0;
  return (
    <main className="container max-w-3xl py-8 sm:py-8 sm:py-10">
      <AdminPageHeading title="Demo data">Example auctions to try the site with.</AdminPageHeading>
      {enabled ? (
        <DemoDataPanel demoAuctions={demoAuctions} />
      ) : (
        <p className="mt-6 rounded-lg border border-line bg-panel p-4 text-sm text-mute">
          Demo data is turned off on this site, so there is nothing to load or remove here.
        </p>
      )}
    </main>
  );
}
