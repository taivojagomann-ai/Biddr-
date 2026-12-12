import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Account closed" };

export default function AccountClosedPage() {
  return (
    <main className="container flex justify-center py-16 sm:py-24">
      <div className="w-full max-w-md">
        <h1 className="font-wide text-3xl font-extrabold tracking-tight">Your account is closed</h1>
        <p className="mt-3 text-sm text-mute">
          Your personal details have been removed and you&apos;ve been signed out. We sent a confirmation to your email address.
        </p>
        <p className="mt-3 text-sm text-mute">For other requests about your data, contact privacy@biddr.org.</p>
        <Link href="/" className="mt-6 inline-flex min-h-11 items-center text-sm underline underline-offset-4 hover:text-signal">
          Back to the home page
        </Link>
      </div>
    </main>
  );
}
