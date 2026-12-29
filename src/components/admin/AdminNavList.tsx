'use client';

// FP-326: the one menu list used by both the desktop sidebar and the phone drawer.
// Markup and classes match the pre-FP-326 sidebar exactly; `touch` (drawer only) only adds a 44 px minimum height.
import { usePathname } from 'next/navigation';
import type { Role } from '@/src/lib/auth/middleware';
import { isLabelGroup, isNavActive, isRestoreGroup, navForRole } from './adminNav';

interface Props {
  role: Role;
  ariaLabel: string;
  touch?: boolean;
  onNavigate?: () => void;
}

export default function AdminNavList({ role, ariaLabel, touch = false, onNavigate }: Props) {
  const pathname = usePathname();
  const nav = navForRole(role);
  const tall = touch ? ' min-h-11' : '';

  function renderChild(child: { href: string; label: string; exact?: boolean }) {
    return (
      <a
        key={child.href}
        href={child.href}
        onClick={onNavigate}
        className={`flex items-center rounded-lg px-3 py-1.5 text-xs font-medium transition-colors${tall} ${
          isNavActive(pathname, child.href, child.exact)
            ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
            : 'text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-500 dark:hover:bg-zinc-800 dark:hover:text-zinc-200'
        }`}
      >
        {child.label}
      </a>
    );
  }

  return (
    <nav aria-label={ariaLabel} className="flex flex-col gap-0.5 p-3">
      {nav.map(item => {
        if (isLabelGroup(item)) {
          return (
            <div key={item.label}>
              <p className="px-3 pb-1 pt-3 text-xs font-semibold uppercase tracking-wide text-zinc-400 dark:text-zinc-600">
                {item.label}
              </p>
              <div className="ml-3 mt-0.5 flex flex-col gap-0.5">
                {item.children.map(renderChild)}
              </div>
            </div>
          );
        }

        if (isRestoreGroup(item)) {
          return (
            <div key={item.href}>
              <a
                href={item.href}
                onClick={onNavigate}
                className={`flex items-center rounded-lg px-3 py-2 text-sm font-medium transition-colors${tall} ${
                  pathname.startsWith('/admin/restore')
                    ? 'bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100'
                    : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100'
                }`}
              >
                {item.label}
              </a>
              <div className="ml-3 mt-0.5 flex flex-col gap-0.5">
                {item.children.map(renderChild)}
              </div>
            </div>
          );
        }

        return (
          <a
            key={item.href}
            href={item.href}
            onClick={onNavigate}
            className={`flex items-center rounded-lg px-3 py-2 text-sm font-medium transition-colors${tall} ${
              isNavActive(pathname, item.href)
                ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100'
            }`}
          >
            {item.label}
          </a>
        );
      })}
    </nav>
  );
}
