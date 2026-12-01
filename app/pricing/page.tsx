import type { Metadata } from 'next';
import Link from 'next/link';
import PublicHeader from '@/src/components/public/PublicHeader';
import PublicFooter, { PUBLIC_FOOTER_LINKS } from '@/src/components/public/PublicFooter';
import {
  ENTERPRISE,
  PRICING_FOOTNOTES,
  PRICING_UNIT_NOTE,
  PUBLIC_PLANS,
  SUPPORT_EMAIL,
  TRIAL_NOTICE,
  formatUsd,
} from '@/src/features/public-site/plans';

// FP-282: public, static, no login and no API call.
export const dynamic = 'force-static';

export const metadata: Metadata = { title: 'Pricing | FlockPulse' };

const cardClass = 'rounded-2xl border border-zinc-200 p-6 dark:border-zinc-800';

export default function Page() {
  return (
    <div className="flex min-h-screen flex-col bg-white dark:bg-black">
      <PublicHeader />
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-12">
        <h1 className="text-3xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">Pricing</h1>
        <p className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">{PRICING_UNIT_NOTE}</p>

        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {PUBLIC_PLANS.map((p) => (
            <section key={p.id} className={cardClass}>
              <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">{p.name}</h2>
              <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                Up to {p.memberLimit.toLocaleString('en-US')} members
              </p>
              <p className="mt-4 text-2xl font-semibold text-zinc-900 dark:text-zinc-50">
                {formatUsd(p.monthlyCents)}
                <span className="text-sm font-normal text-zinc-600 dark:text-zinc-400"> / month</span>
              </p>
              <p className="mt-1 text-sm text-zinc-700 dark:text-zinc-300">or {formatUsd(p.yearlyCents)} / year</p>
            </section>
          ))}
        </div>
        <section className={`${cardClass} mt-4`}>
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">Enterprise</h2>
          <p className="mt-1 text-sm text-zinc-700 dark:text-zinc-300">{ENTERPRISE.text}</p>
        </section>

        <ul className="mt-8 list-disc space-y-2 pl-6 text-sm text-zinc-700 dark:text-zinc-300">
          {PRICING_FOOTNOTES.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>

        <p className="mt-8 text-sm text-zinc-700 dark:text-zinc-300">{TRIAL_NOTICE}</p>
        <p className="mt-2 text-sm text-zinc-700 dark:text-zinc-300">
          To continue after your trial, email{' '}
          <a href={`mailto:${SUPPORT_EMAIL}`} className="underline hover:text-zinc-900 dark:hover:text-zinc-50">
            {SUPPORT_EMAIL}
          </a>
          .
        </p>

        <div className="mt-8">
          <Link
            href="/register/founder"
            className="inline-block rounded-full bg-zinc-900 px-6 py-3 text-sm font-medium text-white transition-colors hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
          >
            Start your community
          </Link>
        </div>

        <nav aria-label="Documents" className="mt-10 border-t border-zinc-200 pt-6 dark:border-zinc-800">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Documents</h2>
          <ul className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm">
            {PUBLIC_FOOTER_LINKS.map((l) => (
              <li key={l.href}>
                <a href={l.href} className="underline text-zinc-700 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-zinc-50">
                  {l.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </main>
      <PublicFooter />
    </div>
  );
}
