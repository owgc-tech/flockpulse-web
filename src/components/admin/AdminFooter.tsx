// FP-185: slim legal and support footer for the admin shell. A server component with static links
// (no hooks, no data). The links open the public pages in a new tab.

export const ADMIN_FOOTER_LINKS: ReadonlyArray<{ href: string; label: string }> = [
  { href: '/privacy', label: 'Privacy Policy' },
  { href: '/terms', label: 'Terms of Service' },
  { href: '/support', label: 'Help & Support' },
];

const linkClass =
  'text-xs text-zinc-600 underline hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100';

export default function AdminFooter() {
  return (
    <footer
      className="shrink-0 border-t border-zinc-200 bg-white px-6 py-2 dark:border-zinc-800 dark:bg-zinc-950"
      aria-label="Legal and support links"
    >
      <nav className="flex flex-wrap items-center justify-center gap-x-6 gap-y-1">
        {ADMIN_FOOTER_LINKS.map((l) => (
          <a key={l.href} href={l.href} target="_blank" rel="noopener noreferrer" className={linkClass}>
            {l.label}
          </a>
        ))}
      </nav>
    </footer>
  );
}
