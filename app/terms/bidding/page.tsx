import type { Metadata } from "next";
import { LegalDocument } from "@/components/legal/legal-document";

export const metadata: Metadata = { title: "Bidding Terms" };
export const dynamic = "force-dynamic";

export default function BiddingTermsPage() {
  return <LegalDocument slug="bidding-terms" title="Bidding Terms" />;
}
