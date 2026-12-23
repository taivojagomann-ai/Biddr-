import Link from "next/link";

/**
 * The frame for visitors without the preview cookie while the pre-launch gate is on (DECISIONS.md point 34):
 * the Biddr. logo on top, the page, and Terms and Privacy at the bottom. No site menu: every other page
 * would only send them back to the Coming soon page.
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
      <div id="content" tabIndex={-1} className="flex-1 outline-none">
        {children}
      </div>
      <footer className="mt-16 border-t border-line pb-[env(safe-area-inset-bottom)]">
        <nav aria-label="Legal" className="container py-6 text-sm">
          <ul className="-mx-2 flex flex-wrap gap-x-2">
            <li>
              <Link href="/terms" className="inline-flex min-h-11 items-center px-2 underline-offset-4 hover:underline">
                Terms
              </Link>
            </li>
            <li>
              <Link href="/privacy" className="inline-flex min-h-11 items-center px-2 underline-offset-4 hover:underline">
                Privacy
              </Link>
            </li>
          </ul>
        </nav>
      </footer>
    </>
  );
}
