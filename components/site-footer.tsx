import Link from "next/link";
import { FooterLinks } from "@/components/footer-links";
import { LeavePreview } from "@/components/prelaunch/leave-preview";

/**
 * Left: the Biddr wordmark (as in the header) linking home. Right: the footer links.
 * Side by side and vertically centred on wider screens; stacked on phones (logo first,
 * then the links). The company details are on the About page, not in the footer.
 */
export function SiteFooter() {
  return (
    <footer data-site-footer className="mt-16 pb-[env(safe-area-inset-bottom)] border-t border-line bg-panel/40">
      <div className="container flex flex-col gap-4 py-8 text-sm md:flex-row md:items-center md:justify-between md:gap-8">
        <div>
          <Link href="/" className="inline-block font-wide text-lg font-extrabold leading-7 tracking-tight">
            Biddr<span className="text-signal">.</span>
            <span className="sr-only">, home</span>
          </Link>
        </div>
        <div className="flex flex-col gap-1 md:items-end">
          <FooterLinks />
          <LeavePreview />
        </div>
      </div>
    </footer>
  );
}
