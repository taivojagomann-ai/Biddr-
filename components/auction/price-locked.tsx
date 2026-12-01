"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { signInToSeePriceHref } from "@/lib/price-visibility";
import { cn } from "@/lib/utils";

/**
 * The stand-in for an amount a signed-out visitor mustn't see (DECISIONS.md point 9):
 * always the same fake "€00,000", blurred, the same width for every car, and hidden from
 * screen readers. The real amount is never sent to the browser, so there is nothing to
 * unblur.
 */
export function PriceBlur({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      data-price-placeholder
      className={cn(
        "inline-block w-[6.5ch] select-none rounded-md bg-field/60 px-1 text-center font-wide font-bold tabular text-chalk/70 blur-[5px]",
        className,
      )}
    >
      €00,000
    </span>
  );
}

/**
 * The placeholder plus "Sign in to see the price", a link to sign in that comes back to this
 * page. Screen readers hear "Price shown to signed-in members." and then the link, whose name
 * matches its visible text (WCAG 2.5.3).
 */
export function PriceLocked({ className, blurClassName, blur = true }: { className?: string; blurClassName?: string; /** false: the sign-in line only (the amounts are blurred elsewhere, e.g. each bid). */ blur?: boolean }) {
  const pathname = usePathname() ?? "/";
  const params = useSearchParams();
  const query = params?.toString();
  const href = signInToSeePriceHref(query ? `${pathname}?${query}` : pathname);
  return (
    <span data-price-locked className={cn("flex flex-col items-start gap-0.5", className)}>
      {blur ? <PriceBlur className={blurClassName} /> : null}
      <span className="text-xs leading-tight text-mute">
        <span className="sr-only">Price shown to signed-in members. </span>
        {/* Above a card's full-size link, so it can be clicked on its own. */}
        <Link href={href} className="relative z-10 inline-flex min-h-6 items-center text-chalk underline underline-offset-4 hover:text-signal">
          Sign in to see the price
        </Link>
      </span>
    </span>
  );
}
