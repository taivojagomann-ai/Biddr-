"use client";
import { OPEN_COOKIE_SETTINGS_EVENT } from "@/lib/cookie-consent";

/** The footer's "Cookie settings": opens the consent panel again so the choice can be changed. */
export function CookieSettingsButton({ className }: { className?: string }) {
  return (
    <button type="button" className={className} onClick={() => window.dispatchEvent(new Event(OPEN_COOKIE_SETTINGS_EVENT))}>
      Cookie settings
    </button>
  );
}
