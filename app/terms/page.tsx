import type { Metadata } from "next";
import { LegalDocument } from "@/components/legal/legal-document";

export const metadata: Metadata = { title: "Terms and Conditions" };
export const dynamic = "force-dynamic";

export default function TermsPage() {
  return <LegalDocument slug="terms" title="Terms and Conditions" />;
}
