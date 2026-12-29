/**
 * FP-326: pure tests for the admin menu rules moved out of AdminSidebar.tsx into adminNav.ts.
 * The REFERENCE below is the ORIGINAL filter and isActive copied verbatim from the pre-FP-326 AdminSidebar,
 * so the extracted functions must produce exactly the same result for every role and path.
 * No network, no database. Run: npx tsx scripts/test-fp326-admin-nav.ts
 */
import { NAV, isLabelGroup, isNavActive, isRestoreGroup, navForRole, type NavItem } from '../src/components/admin/adminNav';
import { isAdminTier, type Role } from '../src/lib/auth/middleware';
import { assertLocalDb } from './lib/assert-local-db';

assertLocalDb(undefined, { allowUnset: true });

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? ` -- ${detail}` : ''}`);
  if (!ok) failed++;
}
function eq(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(name, a === e, `got ${a}, expected ${e}`);
}

// ── REFERENCE: the original logic, copied from the pre-FP-326 AdminSidebar.tsx ──
function referenceNav(role: Role): NavItem[] {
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
function referenceIsActive(pathname: string, href: string, exact?: boolean) {
  if (href === '/admin/restore') return pathname.startsWith('/admin/restore');
  if (exact) return pathname === href;
  return pathname === href || pathname.startsWith(href + '/');
}

const ROLES: Role[] = ['ADMIN', 'SR_COORDINATOR', 'COORDINATOR', 'COMMUNITY_SERVANT', 'LEADER', 'PASTORAL_LEADER', 'MEMBER'];
const labels = (nav: NavItem[]) => nav.flatMap((i) => (isLabelGroup(i) ? [i.label, ...i.children.map((c) => c.label)] : [i.label]));

for (const role of ROLES) {
  eq(`${role}: filtered nav equals the original logic`, navForRole(role), referenceNav(role));
}

// Admin tier sees everything.
for (const role of ['ADMIN', 'SR_COORDINATOR', 'COORDINATOR', 'COMMUNITY_SERVANT'] as Role[]) {
  eq(`${role}: sees the whole NAV`, navForRole(role), NAV);
}
eq('admin menu, in order', labels(navForRole('ADMIN')), [
  'Community', 'Members', 'Roles', 'Groups', 'Invitations', 'Events', 'Event Types',
  'Task Management', 'Task', 'Unavailability', 'Auto-Assign', 'Training', 'Member Progress', 'Courses',
  'Reports', 'Audit Logs', 'Record Restorations',
]);

// Leader tier never sees an adminOnly item.
function adminOnlyLabels(nav: NavItem[]): string[] {
  return nav.flatMap((i) => (isLabelGroup(i) ? i.children.filter((c) => c.adminOnly).map((c) => c.label) : (i.adminOnly ? [i.label] : [])));
}
for (const role of ['LEADER', 'PASTORAL_LEADER'] as Role[]) {
  const nav = navForRole(role);
  eq(`${role}: no adminOnly item`, adminOnlyLabels(nav), []);
  eq(`${role}: menu`, labels(nav), [
    'Community', 'Invitations', 'Events', 'Task Management', 'Unavailability', 'Auto-Assign', 'Training', 'Member Progress', 'Reports',
  ]);
  check(`${role}: Restore group is hidden`, !nav.some(isRestoreGroup));
}
check('Leader: "Task" and "Courses" (adminOnly children of label groups) are hidden, their groups stay',
  !labels(navForRole('LEADER')).includes('Task') && !labels(navForRole('LEADER')).includes('Courses')
  && labels(navForRole('LEADER')).includes('Task Management') && labels(navForRole('LEADER')).includes('Training'));

// A label group whose children are all hidden disappears.
const probe: NavItem[] = [{ label: 'OnlyAdmin', children: [{ href: '/x', label: 'X', adminOnly: true }] }];
const originalNav = [...NAV];
NAV.length = 0; NAV.push(...probe);
eq('label group with no visible children disappears for a Leader', navForRole('LEADER'), []);
eq('...and stays for an Admin', navForRole('ADMIN').length, 1);
NAV.length = 0; NAV.push(...originalNav);

check('navForRole does not mutate NAV', JSON.stringify(NAV) === JSON.stringify(originalNav));

// isActive
const paths = ['/admin/community', '/admin/tasks', '/admin/tasks/unavailability', '/admin/tasks/auto-assign', '/admin/tasks/prayer-leader-auto-assign',
  '/admin/restore', '/admin/restore/courses', '/admin/restore/sessions/abc', '/admin/restorex', '/admin/members', '/admin/members/123', '/admin/membership', '/admin', '/'];
const hrefs: { href: string; exact?: boolean }[] = [
  { href: '/admin/community' }, { href: '/admin/tasks', exact: true }, { href: '/admin/tasks' }, { href: '/admin/tasks/unavailability' },
  { href: '/admin/restore' }, { href: '/admin/restore/courses' }, { href: '/admin/members' }, { href: '/admin/events' },
];
let same = true;
for (const p of paths) for (const h of hrefs) if (isNavActive(p, h.href, h.exact) !== referenceIsActive(p, h.href, h.exact)) same = false;
check('isNavActive equals the original for every path/href pair tried', same);
eq('/admin/restore itself is active on any /admin/restore* path', [isNavActive('/admin/restore/modules', '/admin/restore'), isNavActive('/admin/restore', '/admin/restore')], [true, true]);
eq('exact: /admin/tasks is NOT active on /admin/tasks/auto-assign', isNavActive('/admin/tasks/auto-assign', '/admin/tasks', true), false);
eq('exact: /admin/tasks is active on /admin/tasks', isNavActive('/admin/tasks', '/admin/tasks', true), true);
eq('prefix: /admin/members is active on /admin/members/123 but not /admin/membership',
  [isNavActive('/admin/members/123', '/admin/members'), isNavActive('/admin/membership', '/admin/members')], [true, false]);

console.log(`\n${total - failed}/${total} passed`);
process.exit(failed === 0 ? 0 : 1);
