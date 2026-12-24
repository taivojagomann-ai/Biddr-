"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  analyticsConfigured,
  clearAnalyticsCookies,
  GA_COOKIE_EXPIRES_SECONDS,
  GA_MEASUREMENT_ID,
  OPEN_COOKIE_SETTINGS_EVENT,
  readConsent,
  writeConsent,
  type ConsentChoice,
} from "@/lib/cookie-consent";

type Gtag = (...args: unknown[]) => void;
declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: Gtag;
  }
}

const GA_SCRIPT_ID = "ga4-script";

/**
 * Google Analytics 4 with Consent Mode v2. Consent defaults to "denied" for all four signals
 * before anything else, and the Google script itself is only requested after the visitor
 * accepts, so nothing is sent to Google before a choice and never after "Reject". Advertising
 * signals stay denied even after "Accept": Biddr does not use advertising.
 */
function setDefaultConsent() {
  window.dataLayer = window.dataLayer ?? [];
  if (!window.gtag) {
    window.gtag = function gtag() {
      // gtag.js reads the arguments object itself, an array would not work.
      // eslint-disable-next-line prefer-rest-params
      (window.dataLayer as unknown[]).push(arguments);
    };
    window.gtag("consent", "default", { analytics_storage: "denied", ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied", wait_for_update: 500 });
  }
}

function enableAnalytics() {
  setDefaultConsent();
  const gtag = window.gtag!;
  gtag("consent", "update", { analytics_storage: "granted", ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied" });
  if (document.getElementById(GA_SCRIPT_ID)) return;
  gtag("js", new Date());
  gtag("config", GA_MEASUREMENT_ID, { cookie_expires: GA_COOKIE_EXPIRES_SECONDS });
  const s = document.createElement("script");
  s.id = GA_SCRIPT_ID;
  s.async = true;
  s.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(GA_MEASUREMENT_ID)}`;
  document.head.appendChild(s);
}

function disableAnalytics() {
  if (window.gtag) window.gtag("consent", "update", { analytics_storage: "denied", ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied" });
  clearAnalyticsCookies();
}

/**
 * `analyticsOff`: no analytics run and there is nothing to choose (the pre-launch gate is on and the visitor has the
 * preview cookie, DECISIONS.md points 34 and 42). `legalLinks` false: no link to the Cookie Policy, because that page is
 * closed while the gate is on (point 38).
 */
export function CookieConsent({ analyticsOff = false, legalLinks = true }: { analyticsOff?: boolean; legalLinks?: boolean }) {
  const configured = analyticsConfigured() && !analyticsOff;
  const [choice, setChoice] = useState<ConsentChoice | null>(null);
  const [ready, setReady] = useState(false);
  const [open, setOpen] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const reopened = useRef(false);

  useEffect(() => {
    const saved = readConsent(document.cookie);
    setChoice(saved);
    setReady(true);
    if (configured) {
      setDefaultConsent();
      if (saved === "granted") enableAnalytics();
    }
    const show = () => {
      reopened.current = true;
      setOpen(true);
    };
    window.addEventListener(OPEN_COOKIE_SETTINGS_EVENT, show);
    return () => window.removeEventListener(OPEN_COOKIE_SETTINGS_EVENT, show);
  }, [configured]);

  // After "Cookie settings" the panel takes focus; the first-visit banner does not steal it.
  useEffect(() => {
    if (open && reopened.current) headingRef.current?.focus();
  }, [open]);

  const decide = useCallback((c: ConsentChoice) => {
    writeConsent(c);
    setChoice(c);
    setOpen(false);
    if (c === "granted") enableAnalytics();
    else disableAnalytics();
  }, []);

  if (!ready) return null;
  const visible = open || (configured && choice === null);
  if (!visible) return null;

  return (
    <section
      aria-labelledby="cookie-heading"
      data-cookie-banner
      className="fixed inset-x-0 bottom-0 z-[60] border-t border-line bg-panel pb-[env(safe-area-inset-bottom)] shadow-[0_-8px_24px_rgba(0,0,0,0.4)]"
    >
      <div className="container flex flex-col gap-4 py-4 md:flex-row md:items-center md:justify-between">
        <div className="max-w-2xl text-sm">
          <h2 id="cookie-heading" ref={headingRef} tabIndex={-1} className="font-semibold outline-none">
            Cookies
          </h2>
          {configured ? (
            <p className="mt-1 text-chalk/90">
              We use cookies that are necessary to run Biddr. With your consent we also use Google Analytics cookies to understand how the site is used. Reject is as easy as Accept, and you can change your choice at any time in Cookie settings.
              {legalLinks ? (
                <>
                  {" "}Details are in our{" "}
                  <Link href="/cookies" className="underline underline-offset-4 hover:text-signal">Cookie Policy</Link>.
                </>
              ) : null}
              {choice ? <span className="mt-1 block text-mute">Your current choice: {choice === "granted" ? "analytics accepted" : "analytics rejected"}.</span> : null}
            </p>
          ) : (
            <p className="mt-1 text-chalk/90">
              Biddr currently uses only the cookies that are necessary to run the site, so there is nothing to choose.
              {legalLinks ? (
                <>
                  {" "}Details are in our{" "}
                  <Link href="/cookies" className="underline underline-offset-4 hover:text-signal">Cookie Policy</Link>.
                </>
              ) : null}
            </p>
          )}
        </div>
        {configured ? (
          <div className="flex shrink-0 gap-3">
            {/* Equal weight: same variant, size and width, Reject first. */}
            <Button variant="outline" className="min-w-28 flex-1 md:flex-none" onClick={() => decide("denied")}>
              Reject
            </Button>
            <Button variant="outline" className="min-w-28 flex-1 md:flex-none" onClick={() => decide("granted")}>
              Accept
            </Button>
          </div>
        ) : (
          <Button variant="outline" className="shrink-0" onClick={() => setOpen(false)}>
            Close
          </Button>
        )}
      </div>
    </section>
  );
}
