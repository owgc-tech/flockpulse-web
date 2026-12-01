import type { Metadata } from 'next';
import Link from 'next/link';
import PublicHeader from '@/src/components/public/PublicHeader';
import PublicFooter from '@/src/components/public/PublicFooter';
import {
  ENTERPRISE_LINE,
  PRICING_DOCUMENT_LINKS,
  PRICING_HEADLINE,
  PRICING_INTRO,
  PRICING_P1,
  PRICING_P2,
  PRICING_P3,
  PRICING_P4,
  PRICING_P5,
  PUBLIC_PLANS,
  SUPPORT_EMAIL,
  planLimitText,
  planPriceText,
} from '@/src/features/public-site/plans';

// FP-282: public, static, no login and no API call. The text is Harvey's final pricing text (addendum 4):
// word for word, nothing added. The plan numbers come from PUBLIC_PLANS (tested against the plans table).
export const dynamic = 'force-static';

export const metadata: Metadata = { title: 'Pricing | FlockPulse' };

const cardClass = 'rounded-2xl border border-zinc-200 p-6 dark:border-zinc-800';
const paragraphClass = 'mt-6 text-sm leading-6 text-zinc-700 dark:text-zinc-300';
const linkClass = 'underline hover:text-zinc-900 dark:hover:text-zinc-50';

export default function Page() {
  // Paragraph 2 is the trial sentence; the email in it is a mailto link.
  const [trialBefore, trialAfter] = PRICING_P2.split(SUPPORT_EMAIL);

  return (
    <div className="flex min-h-screen flex-col bg-white dark:bg-black">
      <PublicHeader />
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-12">
        <h1 className="text-3xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">{PRICING_HEADLINE}</h1>
        <p className="mt-4 text-base text-zinc-700 dark:text-zinc-300">{PRICING_INTRO}</p>

        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {PUBLIC_PLANS.map((p) => (
            <section key={p.id} className={cardClass}>
              <p className="text-zinc-700 dark:text-zinc-300">
                <strong className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">{p.name}</strong>
                {` ${planLimitText(p)}: ${planPriceText(p)}`}
              </p>
            </section>
          ))}
          <section className={cardClass}>
            <p className="text-zinc-700 dark:text-zinc-300">
              <strong className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">Enterprise</strong>
              {ENTERPRISE_LINE.slice('Enterprise'.length)}
            </p>
          </section>
        </div>

        <p className={paragraphClass}>{PRICING_P1}</p>
        <p className={paragraphClass}>
          {trialBefore}
          <a href={`mailto:${SUPPORT_EMAIL}`} className={linkClass}>
            {SUPPORT_EMAIL}
          </a>
          {trialAfter}
        </p>
        <p className={paragraphClass}>{PRICING_P3}</p>
        <p className={paragraphClass}>{PRICING_P4}</p>
        <p className={paragraphClass}>{PRICING_P5}</p>
        <p className={paragraphClass}>
          {'Read the '}
          {PRICING_DOCUMENT_LINKS.map((l, i) => (
            <span key={l.href}>
              <a href={l.href} className={linkClass}>
                {l.label}
              </a>
              {i < PRICING_DOCUMENT_LINKS.length - 2 ? ', ' : i === PRICING_DOCUMENT_LINKS.length - 2 ? ' and ' : '.'}
            </span>
          ))}
        </p>

        <div className="mt-8">
          <Link
            href="/register/founder"
            className="inline-block rounded-full bg-zinc-900 px-6 py-3 text-sm font-medium text-white transition-colors hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
          >
            Start your community
          </Link>
        </div>
      </main>
      <PublicFooter />
    </div>
  );
}
