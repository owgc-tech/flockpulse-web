import type { Metadata } from 'next';
import Link from 'next/link';
import { Fraunces, Nunito } from 'next/font/google';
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
// FP-298: look only. Same elements, same words, same order. Each plan line stays ONE sentence: its parts are
// inline <span>s (stacked with CSS display:block), never separate block elements, so the text is unchanged.
export const dynamic = 'force-static';

export const metadata: Metadata = { title: 'Pricing | FlockPulse' };

// FP-298: self-hosted by next/font at build time; the visitor's browser makes no request to Google.
const fraunces = Fraunces({ subsets: ['latin'], weight: ['600', '700'], display: 'swap', variable: '--font-fraunces' });
const nunito = Nunito({ subsets: ['latin'], weight: ['400', '600', '700'], display: 'swap', variable: '--font-nunito' });

// Palette. Light: page #F7EFE6, text #2A2238, muted #5B5468, card #FBF7F1 / border #E6DACB, link #A63B20
// (hover #7E2C17), gold #E8B44A, plum #2A2238. Dark (derived): page #1E1830, text #F7EFE6, muted #D9D0E4,
// card #2A2238 / border #3B3350, links gold #E8B44A.
const heading = 'font-[family-name:var(--font-fraunces)] font-bold';
const focusRing =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2A2238] dark:focus-visible:outline-[#E8B44A]';
const cardBase = 'flex-1 basis-[240px] rounded-[20px] border p-7';
const cardClass = `${cardBase} border-[#E6DACB] bg-[#FBF7F1] text-[#5B5468] dark:border-[#3B3350] dark:bg-[#2A2238] dark:text-[#D9D0E4]`;
// Highlighted (Community): plum with cream text in light mode, cream with plum text in dark mode.
const cardHighlightClass = `${cardBase} border-[#2A2238] bg-[#2A2238] text-[#D9D0E4] dark:border-[#F7EFE6] dark:bg-[#F7EFE6] dark:text-[#5B5468]`;
const paragraphClass = 'max-w-[760px] text-lg leading-[1.6] text-[#5B5468] dark:text-[#D9D0E4]';
const linkClass = `underline underline-offset-2 text-[#A63B20] hover:text-[#7E2C17] dark:text-[#E8B44A] dark:hover:text-[#F2CB7C] ${focusRing}`;

export default function Page() {
  // Paragraph 2 is the trial sentence; the email in it is a mailto link.
  const [trialBefore, trialAfter] = PRICING_P2.split(SUPPORT_EMAIL);
  // Enterprise line: "Enterprise" + " (over 1,500 members): " + a link on the words "contact us" (same words).
  const enterpriseRest = ENTERPRISE_LINE.slice('Enterprise'.length);
  const contactAt = enterpriseRest.lastIndexOf('contact us');
  const enterpriseBefore = enterpriseRest.slice(0, contactAt);
  const enterpriseAfter = enterpriseRest.slice(contactAt + 'contact us'.length);

  return (
    <div className={`${fraunces.variable} ${nunito.variable} flex min-h-screen flex-col bg-[#F7EFE6] dark:bg-[#1E1830]`}>
      <PublicHeader />
      <main className="mx-auto flex w-full max-w-[1120px] flex-1 flex-col gap-10 px-6 py-14 font-[family-name:var(--font-nunito)] text-[#2A2238] dark:text-[#F7EFE6]">
        <h1 className={`${heading} max-w-[820px] text-4xl leading-[1.05] sm:text-5xl lg:text-6xl`}>{PRICING_HEADLINE}</h1>
        <p className="max-w-[640px] text-xl text-[#5B5468] dark:text-[#D9D0E4]">{PRICING_INTRO}</p>

        <div className="flex flex-wrap gap-5">
          {PUBLIC_PLANS.map((p) => {
            const highlighted = p.id === 'community';
            return (
              <section key={p.id} className={highlighted ? cardHighlightClass : cardClass}>
                <p>
                  <span
                    className={`${heading} block text-[30px] leading-tight ${
                      highlighted ? 'text-[#E8B44A] dark:text-[#2A2238]' : 'text-[#2A2238] dark:text-[#F7EFE6]'
                    }`}
                  >
                    {p.name}
                  </span>{' '}
                  <span className="mt-1 block text-lg">{`${planLimitText(p)}:`}</span>{' '}
                  <span
                    className={`${heading} mt-3 block text-[26px] leading-tight ${
                      highlighted ? 'text-[#F7EFE6] dark:text-[#2A2238]' : 'text-[#2A2238] dark:text-[#F7EFE6]'
                    }`}
                  >
                    {planPriceText(p)}
                  </span>
                </p>
              </section>
            );
          })}
        </div>

        <section className="rounded-[20px] border-2 border-[#2A2238] p-7 text-lg text-[#5B5468] dark:border-[#8C7FA6] dark:text-[#D9D0E4]">
          <p>
            <strong className={`${heading} text-[26px] text-[#2A2238] dark:text-[#F7EFE6]`}>Enterprise</strong>
            {enterpriseBefore}
            <a href={`mailto:${SUPPORT_EMAIL}`} className={linkClass}>
              contact us
            </a>
            {enterpriseAfter}
          </p>
        </section>

        <div className="flex flex-col gap-6 border-t border-[#E6DACB] pt-10 dark:border-[#3B3350]">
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
        </div>

        <div>
          <Link
            href="/register/founder"
            className={`inline-flex min-h-[44px] items-center rounded-full bg-[#E8B44A] px-8 py-3.5 text-base font-bold text-[#2A2238] transition-colors hover:bg-[#D9A23A] ${focusRing}`}
          >
            Start your community
          </Link>
        </div>
      </main>
      <PublicFooter />
    </div>
  );
}
