'use client';

// FP-326: phone navigation (below md). A menu button opens a left drawer with the same menu as the desktop sidebar.
// The panel is portalled to document.body because the button sits in a transformed wrapper (a fixed child of a
// transformed element is positioned against that element, not the screen).
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePathname } from 'next/navigation';
import type { Role } from '@/src/lib/auth/middleware';
import AdminNavList from './AdminNavList';

export default function AdminNavDrawer({ role }: { role: Role }) {
  const pathname = usePathname();
  // The drawer is open for the path it was opened on, so any route change closes it with no effect needed.
  const [openFor, setOpenFor] = useState<string | null>(null);
  const isOpen = openFor === pathname;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  const close = () => setOpenFor(null);

  useEffect(() => {
    if (!isOpen) return;
    const button = buttonRef.current;
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpenFor(null);
      }
    };
    document.addEventListener('keydown', onKey);
    // The page behind must not scroll while the drawer is open.
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
      button?.focus();
    };
  }, [isOpen]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-label="Open menu"
        aria-expanded={isOpen}
        aria-controls={panelId}
        onClick={() => setOpenFor(pathname)}
        className="flex h-11 w-11 items-center justify-center rounded-lg text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800 md:hidden"
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M4 7h16M4 12h16M4 17h16" />
        </svg>
      </button>
      {isOpen && createPortal(
        <div className="md:hidden">
          <div aria-hidden="true" onClick={close} className="fixed inset-0 z-50 bg-black/40" />
          <div
            ref={panelRef}
            id={panelId}
            tabIndex={-1}
            className="fixed left-0 top-0 z-50 flex h-screen supports-[height:100dvh]:h-dvh w-72 max-w-[85vw] flex-col overflow-y-auto overscroll-contain border-r border-zinc-200 bg-white shadow-xl outline-none transition-transform duration-200 starting:-translate-x-full motion-reduce:transition-none dark:border-zinc-800 dark:bg-zinc-950"
          >
            <div className="flex items-center justify-between px-3 pt-2">
              <span className="px-3 text-xs font-semibold uppercase tracking-wide text-zinc-400 dark:text-zinc-600">Menu</span>
              <button
                type="button"
                aria-label="Close menu"
                onClick={close}
                className="flex h-11 w-11 items-center justify-center rounded-lg text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <svg aria-hidden="true" viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </div>
            <AdminNavList role={role} ariaLabel="Main menu" touch onNavigate={close} />
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
