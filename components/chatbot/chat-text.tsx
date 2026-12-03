import Link from "next/link";
import { Fragment } from "react";

/**
 * The assistant's answer as safe React elements: paragraphs, "- " lists, **bold** and
 * Markdown links. Only links to Biddr's own pages ("/...") become links; anything else
 * stays plain text, so an answer can never send someone to another site.
 */
function inline(text: string, key: string, onNavigate?: () => void) {
  const parts: React.ReactNode[] = [];
  const re = /\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    if (m[1] !== undefined) {
      const href = m[2]!;
      parts.push(
        href.startsWith("/") && !href.startsWith("//") ? (
          <Link key={`${key}-${i++}`} href={href} onClick={onNavigate} className="font-semibold underline underline-offset-4 hover:text-signal">
            {m[1]}
          </Link>
        ) : (
          m[1]
        ),
      );
    } else {
      parts.push(<strong key={`${key}-${i++}`}>{m[3]}</strong>);
    }
    last = re.lastIndex;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

/** onNavigate runs when a Biddr link is followed (the chat panel closes before the page changes). */
export function ChatText({ text, onNavigate }: { text: string; onNavigate?: () => void }) {
  const blocks = text.trim().split(/\n{2,}/);
  return (
    <>
      {blocks.map((block, b) => {
        const lines = block.split("\n");
        if (lines.every((l) => /^\s*[-*] /.test(l))) {
          return (
            <ul key={b} className="list-disc space-y-1 pl-5">
              {lines.map((l, i) => (
                <li key={i}>{inline(l.replace(/^\s*[-*] /, ""), `${b}-${i}`, onNavigate)}</li>
              ))}
            </ul>
          );
        }
        return (
          <p key={b}>
            {lines.map((l, i) => (
              <Fragment key={i}>
                {i > 0 ? <br /> : null}
                {inline(l, `${b}-${i}`, onNavigate)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </>
  );
}
