// FP-282: footer of the public pages (home, pricing). Server component, no hooks.
// The six legal links are a constant so scripts/test-fp282-public-site.ts can check them.

import { SUPPORT_EMAIL } from '@/src/features/public-site/plans';

export const PUBLIC_FOOTER_LINKS: ReadonlyArray<{ href: string; label: string }> = [
  { href: '/privacy', label: 'Privacy Policy' },
  { href: '/terms', label: 'Terms of Service' },
  { href: '/subscription-agreement', label: 'Subscription Agreement' },
  { href: '/data-processing-agreement', label: 'Data Processing Agreement' },
  { href: '/sub-processors', label: 'Sub-processors' },
  { href: '/support', label: 'Help & Support' },
];

const linkClass = 'text-xs text-zinc-600 underline hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100';

export default function PublicFooter() {
  return (
    <footer
      className="border-t border-zinc-200 bg-white px-4 py-6 dark:border-zinc-800 dark:bg-zinc-950"
      aria-label="Legal and support links"
    >
      <nav className="mx-auto flex max-w-5xl flex-wrap items-center justify-center gap-x-6 gap-y-2">
        {PUBLIC_FOOTER_LINKS.map((l) => (
          <a key={l.href} href={l.href} className={linkClass}>
            {l.label}
          </a>
        ))}
        <a href={`mailto:${SUPPORT_EMAIL}`} className={linkClass}>
          {SUPPORT_EMAIL}
        </a>
      </nav>
    </footer>
  );
}
