import { Fragment } from "react";
import { LEGAL_DOC, lastPublished, parseLegalText, readLegalText, type LegalBlock, type LegalSlug } from "@/lib/legal-text";

const LINK = "text-chalk underline underline-offset-4 hover:text-signal";
// [text](https://…) links and bare email addresses.
const INLINE = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|([A-Za-z0-9._-]+@biddr\.org)/g;

function Inline({ text }: { text: string }) {
  const out: React.ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0;
    if (at > last) out.push(<Fragment key={i++}>{text.slice(last, at)}</Fragment>);
    if (m[1]) out.push(<a key={i++} href={m[2]} className={LINK} rel="noopener noreferrer">{m[1]}</a>);
    else out.push(<a key={i++} href={`mailto:${m[3]}`} className={LINK}>{m[3]}</a>);
    last = at + m[0].length;
  }
  if (last < text.length) out.push(<Fragment key={i++}>{text.slice(last)}</Fragment>);
  return <>{out}</>;
}

function Block({ block }: { block: LegalBlock }) {
  switch (block.kind) {
    case "h2":
      return <h2 className="mt-10 font-wide text-xl font-extrabold tracking-tight">{block.text}</h2>;
    case "h3":
      return <h3 className="mt-6 font-semibold">{block.text}</h3>;
    case "ul":
      return (
        <ul className="mt-3 list-disc space-y-1 pl-6">
          {block.items.map((t, n) => <li key={n}><Inline text={t} /></li>)}
        </ul>
      );
    default:
      return <p className="mt-3 text-chalk/90"><Inline text={block.text} /></p>;
  }
}

/** A text kept in content/legal that is not one of the three versioned documents (the Cookie Policy). */
export function StaticLegalPage({ title, text, doc }: { title: string; text: string; doc: string }) {
  const blocks = parseLegalText(text);
  return (
    <main className="container max-w-2xl py-12 sm:py-16" data-legal={doc}>
      <h1 className="font-wide text-3xl font-extrabold tracking-tight">{title}</h1>
      <div className="mt-6 text-[15px] leading-relaxed">
        {blocks.map((b, n) => <Block key={n} block={b} />)}
      </div>
    </main>
  );
}

/** One of the three legal documents, as published. The date is when the current text was published. */
export async function LegalDocument({ slug, title }: { slug: LegalSlug; title: string }) {
  const [blocks, published] = await Promise.all([Promise.resolve(parseLegalText(readLegalText(slug))), lastPublished(slug)]);
  return (
    <main className="container max-w-2xl py-12 sm:py-16" data-legal={LEGAL_DOC[slug]}>
      <h1 className="font-wide text-3xl font-extrabold tracking-tight">{title}</h1>
      {published && (
        <p className="mt-2 text-sm text-mute">
          Last updated: {new Date(published).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}
        </p>
      )}
      <div className="mt-6 text-[15px] leading-relaxed">
        {blocks.map((b, n) => <Block key={n} block={b} />)}
      </div>
    </main>
  );
}
