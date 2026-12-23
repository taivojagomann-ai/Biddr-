import Link from "next/link";

/**
 * The frame for visitors without the preview cookie while the pre-launch gate is on (DECISIONS.md point 34):
 * the Biddr. logo on top and the page. No site menu and no legal links: every other page, the legal pages included
 * (placeholders until launch, DECISIONS.md point 38), would only send them back to the Coming soon page.
 */
export function PrelaunchShell({ children }: { children: React.ReactNode }) {
  return (
    <>
      <header className="border-b border-line">
        <div className="container flex h-14 items-center">
          <Link href="/" className="inline-flex min-h-11 items-center font-wide text-lg font-extrabold tracking-tight">
            Biddr<span className="text-signal">.</span>
            <span className="sr-only">, home</span>
          </Link>
        </div>
      </header>
      <div id="content" tabIndex={-1} className="flex-1 outline-none pb-16">
        {children}
      </div>
    </>
  );
}
