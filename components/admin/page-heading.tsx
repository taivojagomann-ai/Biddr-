import Link from "next/link";
import { ArrowLeft } from "lucide-react";

/**
 * The heading of an admin list page, the same everywhere (DECISIONS.md point 54): the tab's name, an optional count,
 * then one line saying what the page is for. The section title and the tabs are above it (components/admin/admin-shell.tsx).
 */
export function AdminPageHeading({ title, count, children }: { title: string; count?: number; children?: React.ReactNode }) {
  return (
    <>
      <h2 className="font-wide text-2xl font-extrabold tracking-tight">
        {title}
        {count !== undefined ? <> <span className="font-sans text-xl font-semibold text-mute tabular">({count})</span></> : null}
      </h2>
      {children ? <p className="mt-1 text-sm text-mute">{children}</p> : null}
    </>
  );
}

/** The one back link of the admin area, on detail pages only: it returns to the tab the item belongs to. */
export function AdminBackLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className="inline-flex min-h-11 items-center gap-1.5 text-sm text-mute hover:text-chalk focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal">
      <ArrowLeft aria-hidden className="size-4" />
      <span>{children}</span>
    </Link>
  );
}
