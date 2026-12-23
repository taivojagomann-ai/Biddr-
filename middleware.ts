import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { hasPreviewAccess, isAsset, isExempt, PRELAUNCH_HEADER, PREVIEW_COOKIE, prelaunchOn } from "@/lib/prelaunch";
import { getVerifiedUser } from "@/lib/supabase/verified-user";

const PROTECTED = ["/admin", "/sell", "/account", "/two-factor"];

/**
 * The pre-launch gate (DECISIONS.md point 34), checked before anything else so no page content is produced for visitors
 * without access. Returns the response to send, or null when the visitor may continue to the normal pages.
 */
async function prelaunchGate(request: NextRequest): Promise<NextResponse | null> {
  const { pathname } = request.nextUrl;
  if (isAsset(pathname)) return null;
  if (await hasPreviewAccess(request.cookies.get(PREVIEW_COOKIE)?.value)) {
    // In through /test: the Coming soon page itself has nothing left to show.
    return pathname === "/coming-soon" ? NextResponse.redirect(new URL("/", request.url), 302) : null;
  }
  const headers = new Headers(request.headers);
  headers.set(PRELAUNCH_HEADER, "1");
  if (pathname === "/") return NextResponse.rewrite(new URL("/coming-soon", request.url), { request: { headers } });
  if (isExempt(pathname)) return NextResponse.next({ request: { headers } });
  // Everything else goes back to "/" (302); only programs (not pages) calling the API get a plain 404.
  if (pathname.startsWith("/api/")) return new NextResponse("Not found", { status: 404 });
  return NextResponse.redirect(new URL("/", request.url), 302);
}

export async function middleware(request: NextRequest) {
  if (prelaunchOn()) {
    const gate = await prelaunchGate(request);
    if (gate) return gate;
  }
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (toSet) => {
          toSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          toSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        },
      },
    },
  );

  const { user, aal } = await getVerifiedUser(supabase);

  const { pathname, search } = request.nextUrl;
  if (!user && PROTECTED.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    url.searchParams.set("next", `${pathname}${search}`);
    const redirect = NextResponse.redirect(url);
    // Keep any refreshed session cookies set above.
    response.cookies.getAll().forEach((c) => redirect.cookies.set(c));
    return redirect;
  }

  // Admin pages need two-step verification. An admin whose session hasn't passed
  // it goes to /two-factor and comes back to the same page. Non-admins fall
  // through to the admin layout, which answers 404.
  if (user && (pathname === "/admin" || pathname.startsWith("/admin/"))) {
    if (aal !== "aal2") {
      const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle<{ role: string }>();
      if (profile?.role === "admin") {
        const url = request.nextUrl.clone();
        url.pathname = "/two-factor";
        url.search = "";
        url.searchParams.set("next", `${pathname}${search}`);
        const redirect = NextResponse.redirect(url);
        response.cookies.getAll().forEach((c) => redirect.cookies.set(c));
        return redirect;
      }
    }
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest|api/stripe/webhook|.*\\.(?:png|jpg|jpeg|webp|svg)$).*)"],
};
