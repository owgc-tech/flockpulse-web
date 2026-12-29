'use client';

import type { Role } from '@/src/lib/auth/middleware';
import AdminNavList from './AdminNavList';

// FP-326: the menu data and rules live in adminNav.ts and the list in AdminNavList.tsx. This is the desktop
// sidebar: hidden below md (phones use AdminNavDrawer), unchanged from md up.
export default function AdminSidebar({ role }: { role: Role }) {
  return (
    <aside className="hidden md:flex w-56 overflow-y-auto flex-shrink-0 flex-col border-r border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
      <AdminNavList role={role} ariaLabel="Main menu" />
    </aside>
  );
}
