import "server-only";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { stripHtmlComments } from "@/lib/strip-html";

/**
 * Biddr's own content for the support assistant (DECISIONS.md point 19): the legal texts
 * (content/legal/*.md), the How it works page (content/generated/how-it-works.md, made from
 * the page by scripts/build-chat-content.tsx), the FAQ (content/faq.md) and the public rules
 * in DECISIONS.md. Read on the server and kept in memory; rebuilt when any file changes (by
 * modification time), so the prompt-cache prefix stays byte-identical between changes.
 */

/** DECISIONS.md points that are public rules (fees, holds, timings, inspections, history reports, selling, post-auction sale, support). */
const PUBLIC_POINTS = new Set(["2", "3", "4", "5", "6", "9", "10", "11", "12", "12a", "14", "15", "16", "17", "19"]);

const ROOT = process.cwd();
const sources = () => {
  const legal = join(ROOT, "content", "legal");
  let legalFiles: string[] = [];
  try {
    legalFiles = readdirSync(legal).filter((f) => f.endsWith(".md")).sort();
  } catch {
    /* none */
  }
  return [
    { title: "How it works (biddr page /how-it-works)", path: join(ROOT, "content", "generated", "how-it-works.md") },
    { title: "FAQ", path: join(ROOT, "content", "faq.md") },
    ...legalFiles.map((f) => ({ title: `Legal text: ${f.replace(/\.md$/, "")}`, path: join(legal, f) })),
    { title: "Biddr's public rules (from the product decisions)", path: join(ROOT, "DECISIONS.md"), filter: publicRules },
  ];
};

/** Only the numbered points listed in PUBLIC_POINTS, without implementation notes in backticks. */
function publicRules(markdown: string): string {
  return markdown
    .split("\n")
    .filter((line) => {
      const m = /^(\d+a?)\. \*\*/.exec(line);
      return Boolean(m && PUBLIC_POINTS.has(m[1]!));
    })
    .map((line) => line.replace(/`[^`]*`/g, "").replace(/\(\s*(?:migration\s*)?\d{4}\s*\)/gi, "").replace(/ {2,}/g, " "))
    .join("\n\n");
}

let cached: { key: string; text: string; version: string } | null = null;

/** The content block for the system prompt, and a short version hash (changes when any file does). */
export function biddrContent(): { text: string; version: string } {
  const list = sources();
  const key = list
    .map((s) => {
      try {
        return `${s.path}:${statSync(s.path).mtimeMs}`;
      } catch {
        return `${s.path}:missing`;
      }
    })
    .join("|");
  if (cached && cached.key === key) return cached;

  const parts = list.map((s) => {
    let body = "";
    try {
      body = readFileSync(s.path, "utf8");
    } catch {
      body = "(not available)";
    }
    if (s.filter) body = s.filter(body);
    body = stripHtmlComments(body).trim();
    return `<document title="${s.title}">\n${body}\n</document>`;
  });
  const text = parts.join("\n\n");
  cached = { key, text, version: createHash("sha256").update(text).digest("hex").slice(0, 12) };
  return cached;
}
