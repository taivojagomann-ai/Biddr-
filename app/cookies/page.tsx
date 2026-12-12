import type { Metadata } from "next";
import { StaticLegalPage } from "@/components/legal/legal-document";
import { readCookiePolicyText } from "@/lib/legal-text";

export const metadata: Metadata = { title: "Cookie Policy" };

export default function CookiePolicyPage() {
  return <StaticLegalPage title="Cookie Policy" text={readCookiePolicyText()} doc="cookies" />;
}
