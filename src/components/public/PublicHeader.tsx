// FP-282: header of the public pages (home, pricing). Server component, no hooks.

import Link from 'next/link';

export default function PublicHeader() {
  return (
    <header className="border-b border-zinc-200 dark:border-zinc-800">
      <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-4 px-4 py-4">
        {/* The logo PNG has a white background, so it stays on a white rounded wrapper in dark mode too. */}
        <Link href="/" className="inline-block rounded-lg bg-white p-1">
          {/* Plain <img> like LegalPage and the login page: one small static PNG, no image optimization needed. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/flockpulse-logo.png" alt="FlockPulse" className="h-auto w-40" />
        </Link>
        <nav aria-label="Main" className="flex items-center gap-6 text-sm">
          <Link href="/pricing" className="text-zinc-700 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-zinc-50">
            Pricing
          </Link>
          <Link href="/login" className="text-zinc-700 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-zinc-50">
            Log in
          </Link>
        </nav>
      </div>
    </header>
  );
}
