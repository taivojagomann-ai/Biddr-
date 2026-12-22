"use client";
import { usePathname } from "next/navigation";

/** The admin area has its own top bar and no footer (DECISIONS.md point 32), so the site's are left out there. */
export function HideOnAdmin({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  if (pathname === "/admin" || pathname?.startsWith("/admin/")) return null;
  return <>{children}</>;
}
