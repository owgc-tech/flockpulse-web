// FP-326: the admin menu data and its pure rules, shared by the desktop sidebar and the phone drawer.
// Moved out of AdminSidebar.tsx with no change in behavior.
import { isAdminTier, type Role } from '@/src/lib/auth/middleware';

export interface NavLeaf {
  href: string;
  label: string;
  adminOnly: boolean;
  exact?: boolean;
}

// Record Restorations: parent href redirects to the first child, and the
// whole group is gated wholesale via the parent's single adminOnly — children
// carry no independent adminOnly. Unchanged from the pre-FP-137 shape.
export interface NavRestoreGroup {
  href: string;
  label: string;
  adminOnly: boolean;
  children: { href: string; label: string }[];
}

// Formation/Reports: a plain-text, non-navigational heading (no href, no
// redirect route — DIP-FP-135-FP-137-web's explicit deviation from Restore's
// clickable-parent pattern) whose children are gated INDEPENDENTLY, since
// unlike Restore, these groups mix adminOnly: true and adminOnly: false
// children under one heading.
export interface NavLabelGroup {
  label: string;
  children: NavLeaf[];
}

export type NavItem = NavLeaf | NavRestoreGroup | NavLabelGroup;

export function isRestoreGroup(item: NavItem): item is NavRestoreGroup {
  return 'children' in item && 'href' in item;
}

export function isLabelGroup(item: NavItem): item is NavLabelGroup {
  return 'children' in item && !('href' in item);
}

// DIP-FP-114-web: adminOnly items are hidden entirely for Leader-tier — Members/
// Groups/Formation/Restore stay fully excluded (not read-only), so a nav link
// that would just 403 isn't shown. Everything else Leader-tier can reach.
export const NAV: NavItem[] = [
  { href: '/admin/community', label: 'Community', adminOnly: false },
  { href: '/admin/members', label: 'Members', adminOnly: true },
  { href: '/admin/roles', label: 'Roles', adminOnly: true },
  { href: '/admin/groups', label: 'Groups', adminOnly: true },
  { href: '/admin/invitations', label: 'Invitations', adminOnly: false },
  { href: '/admin/events', label: 'Events', adminOnly: false },
  { href: '/admin/event-types', label: 'Event Types', adminOnly: true },
  {
    label: 'Task Management',
    children: [
      { href: '/admin/tasks', label: 'Task', adminOnly: true, exact: true },
      { href: '/admin/tasks/unavailability', label: 'Unavailability', adminOnly: false },
      { href: '/admin/tasks/auto-assign', label: 'Auto-Assign', adminOnly: false },
    ],
  },
  {
    label: 'Training',
    children: [
      { href: '/admin/training-progress', label: 'Member Progress', adminOnly: false },
      { href: '/admin/training', label: 'Courses', adminOnly: true },
    ],
  },
  { href: '/admin/reports', label: 'Reports', adminOnly: false },
  { href: '/admin/audit-logs', label: 'Audit Logs', adminOnly: true },
  {
    href: '/admin/restore',
    label: 'Record Restorations',
    adminOnly: true,
    children: [
      { href: '/admin/restore/courses', label: 'Courses' },
      { href: '/admin/restore/modules', label: 'Modules' },
      { href: '/admin/restore/sessions', label: 'Sessions' },
    ],
  },
];

// Each item type is filtered by its own gating rule: leaves and Restore's
// group are gated wholesale by their own adminOnly; label groups filter
// their children independently and disappear entirely if that leaves none.
export function navForRole(role: Role): NavItem[] {
  const admin = isAdminTier(role);
  return NAV.flatMap((item): NavItem[] => {
    if (isLabelGroup(item)) {
      const children = item.children.filter(child => admin || !child.adminOnly);
      return children.length > 0 ? [{ ...item, children }] : [];
    }
    if (admin || !item.adminOnly) return [item];
    return [];
  });
}

// DIP-FP-180-adj-5: exact opts a leaf out of the prefix match — needed for
// /admin/tasks now that /admin/tasks/prayer-leader-auto-assign and
// /admin/tasks/food-assignment-auto-assign are genuine sibling nav entries
// (not detail/sub-pages of the Tasks catalog), which the old prefix-only
// check would otherwise also light up as active on the Task link.
export function isNavActive(pathname: string, href: string, exact?: boolean): boolean {
  if (href === '/admin/restore') return pathname.startsWith('/admin/restore');
  if (exact) return pathname === href;
  return pathname === href || pathname.startsWith(href + '/');
}
