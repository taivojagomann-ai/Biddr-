import "server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getServerSupabase } from "@/lib/supabase/server";

/** The published legal texts live in content/legal (verbatim from docs/terms-final.txt). */
export type LegalSlug = "terms" | "bidding-terms" | "privacy";
export const LEGAL_DOC: Record<LegalSlug, "terms" | "bidding" | "privacy"> = {
  terms: "terms",
  "bidding-terms": "bidding",
  privacy: "privacy",
};

export type LegalBlock =
  | { kind: "h2"; text: string }
  | { kind: "h3"; text: string }
  | { kind: "p"; text: string }
  | { kind: "ul"; items: string[] };

export function readLegalText(slug: LegalSlug): string {
  return readFileSync(join(process.cwd(), "content", "legal", `${slug}.md`), "utf8");
}

/** The Cookie Policy (content/legal/cookies.md). Not versioned like the three documents above. */
export function readCookiePolicyText(): string {
  return readFileSync(join(process.cwd(), "content", "legal", "cookies.md"), "utf8");
}

/**
 * Lines of the text become blocks: "5. Sellers" a section heading, "5.2 Seller warranties" a
 * sub-heading, "* item" list items, everything else a paragraph. The wording is never changed.
 */
export function parseLegalText(text: string): LegalBlock[] {
  const blocks: LegalBlock[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (/^\d+\. \S/.test(line) && line.length <= 60 && !/[.:;]$/.test(line)) {
      blocks.push({ kind: "h2", text: line });
    } else if (/^\d+\.\d+ \S/.test(line) && line.length <= 70 && !/[.:;]$/.test(line)) {
      blocks.push({ kind: "h3", text: line });
    } else if (line.startsWith("* ")) {
      const last = blocks[blocks.length - 1];
      if (last?.kind === "ul") last.items.push(line.slice(2));
      else blocks.push({ kind: "ul", items: [line.slice(2)] });
    } else {
      blocks.push({ kind: "p", text: line });
    }
  }
  return blocks;
}

/** When the current text of a document was published (null if nothing is recorded yet). */
export async function lastPublished(slug: LegalSlug): Promise<string | null> {
  const { data } = await getServerSupabase()
    .from("legal_documents")
    .select("published_at")
    .eq("doc", LEGAL_DOC[slug])
    .lte("effective_at", new Date().toISOString())
    .order("effective_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ published_at: string }>();
  return data?.published_at ?? null;
}
