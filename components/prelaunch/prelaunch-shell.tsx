import Link from "next/link";
import { CookieSettingsButton } from "@/components/cookies/cookie-settings-button";
import { analyticsConfigured } from "@/lib/cookie-consent";

/**
 * The frame for visitors without the preview cookie while the pre-launch gate is on (DECISIONS.md point 34):
 * the Biddr. logo on top and the page, and "Cookie settings" at the bottom when analytics are set up (the public
 * can accept or reject them, DECISIONS.md point 42). No site menu and no legal links: every other page, the legal pages included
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
      {analyticsConfigured() ? (
        <footer className="border-t border-line pb-[env(safe-area-inset-bottom)]">
          <div className="container py-3 text-sm">
            <CookieSettingsButton className="inline-flex min-h-11 items-center underline-offset-4 hover:underline" />
          </div>
        </footer>
      ) : null}
    </>
  );
}
