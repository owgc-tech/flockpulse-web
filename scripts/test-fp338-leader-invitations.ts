/**
 * FP-338: pure tests for who may invite which role and who may revoke which invitation, plus static
 * checks that the service, routes, action and pages use them in the right order. No network, no
 * database. Run: npx tsx scripts/test-fp338-leader-invitations.ts
 */
import { readFileSync } from 'node:fs';
import {
  LEADER_INVITABLE_TIERS,
  canInviteTier,
  canRevokeInvitation,
  filterRoleCatalogForInviter,
  isInvitedByViewer,
} from '../src/features/invitations/invitationPermissions';
import { assertLocalDb } from './lib/assert-local-db';

assertLocalDb(undefined, { allowUnset: true });

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? ` -- ${detail}` : ''}`);
  if (!ok) failed++;
}
const read = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

console.log('\n=== canInviteTier');
for (const t of ['ADMIN', 'LEADER', 'MEMBER']) check(`Admin tier may invite ${t}`, canInviteTier(true, t) === true);
check('Admin tier may invite an unknown tier string too (unchanged behaviour)', canInviteTier(true, 'SOMETHING') === true);
check('Leader may NOT invite ADMIN', canInviteTier(false, 'ADMIN') === false);
check('Leader may invite LEADER', canInviteTier(false, 'LEADER') === true);
check('Leader may invite MEMBER', canInviteTier(false, 'MEMBER') === true);
for (const t of ['SR_COORDINATOR', 'COORDINATOR', 'SOMETHING', '', 'member', 'Leader']) {
  check(`Leader may NOT invite unknown tier "${t}"`, canInviteTier(false, t) === false);
}
check('LEADER_INVITABLE_TIERS is exactly MEMBER and LEADER', JSON.stringify([...LEADER_INVITABLE_TIERS]) === '["MEMBER","LEADER"]');

console.log('\n=== canRevokeInvitation');
const ME = '11111111-aaaa-4aaa-8aaa-111111111111';
const OTHER = '22222222-bbbb-4bbb-8bbb-222222222222';
check('Admin tier revokes their own', canRevokeInvitation({ callerIsAdminTier: true, callerMemberId: ME, invitedBy: ME }) === true);
check("Admin tier revokes someone else's", canRevokeInvitation({ callerIsAdminTier: true, callerMemberId: ME, invitedBy: OTHER }) === true);
check('Leader revokes their own', canRevokeInvitation({ callerIsAdminTier: false, callerMemberId: ME, invitedBy: ME }) === true);
check("Leader may NOT revoke someone else's", canRevokeInvitation({ callerIsAdminTier: false, callerMemberId: ME, invitedBy: OTHER }) === false);
check('ids that differ only in case do not match for a Leader',
  canRevokeInvitation({ callerIsAdminTier: false, callerMemberId: ME.toUpperCase(), invitedBy: ME }) === false);
check('an empty caller id never matches, even an empty invited_by',
  canRevokeInvitation({ callerIsAdminTier: false, callerMemberId: '', invitedBy: '' }) === false);

console.log('\n=== filterRoleCatalogForInviter');
const catalog = [
  { id: 'a', tier: 'ADMIN', name: 'Admin' },
  { id: 'b', tier: 'LEADER', name: 'Leader' },
  { id: 'c', tier: 'MEMBER', name: 'Member' },
  { id: 'd', tier: 'ADMIN', name: 'Sr Coordinator' },
  { id: 'e', tier: 'LEADER', name: 'Pastoral Leader' },
];
check('Admin tier sees every entry, same order', filterRoleCatalogForInviter(catalog, true).map(e => e.id).join() === 'a,b,c,d,e');
check('Leader sees no ADMIN-tier entry, order kept', filterRoleCatalogForInviter(catalog, false).map(e => e.id).join() === 'b,c,e');
check('the input list is not changed', catalog.length === 5);
check('an empty list stays empty', filterRoleCatalogForInviter([], false).length === 0);

console.log('\n=== isInvitedByViewer (the invited_by_me flag)');
check('viewer sent it', isInvitedByViewer(ME, ME) === true);
check('someone else sent it', isInvitedByViewer(OTHER, ME) === false);
check('no viewer id (the API list route passes one, but be safe) is false', isInvitedByViewer(ME, undefined) === false);
check('empty viewer id is false', isInvitedByViewer(ME, '') === false);

console.log('\n=== Static: order and wiring');
const service = read('src/features/invitations/invitation.service.ts');
const inviteFn = service.slice(service.indexOf('export async function inviteMember('), service.indexOf('export async function listInvitations('));
const iRole = inviteFn.indexOf('getRoleCatalogEntryById(');
const iGuard = inviteFn.indexOf('canInviteTier(callerIsAdminTier, roleEntry.tier)');
const iDup = inviteFn.indexOf('pendingInvitationExistsForEmail(');
const iAuth = inviteFn.indexOf('generateLink(');
check('inviteMember: role lookup, then tier guard, then duplicate check, then Auth user',
  iRole >= 0 && iGuard > iRole && iDup > iGuard && iAuth > iDup, `${iRole},${iGuard},${iDup},${iAuth}`);
check("inviteMember: guard throws code 'FORBIDDEN_SCOPE'", /canInviteTier[\s\S]{0,300}FORBIDDEN_SCOPE/.test(inviteFn));
check('InviteMemberInput has a required callerIsAdminTier: boolean', /callerIsAdminTier: boolean;/.test(service) && !/callerIsAdminTier\?/.test(service));

const revokeFn = service.slice(service.indexOf('export async function revokeInvitation('));
const rNotFound = revokeFn.indexOf("'NOT_FOUND'");
const rGuard = revokeFn.indexOf('canRevokeInvitation(');
const rPending = revokeFn.indexOf("invitation.status !== 'PENDING'");
const rDelete = revokeFn.indexOf('deleteUser(');
check('revokeInvitation: NOT_FOUND, then owner guard, then NOT_PENDING, then deleteUser',
  rNotFound >= 0 && rGuard > rNotFound && rPending > rGuard && rDelete > rPending, `${rNotFound},${rGuard},${rPending},${rDelete}`);
check('revokeInvitation: signature takes actorMemberId and callerIsAdminTier; RPC arg name unchanged',
  /actorMemberId: string,[\s\S]{0,200}callerIsAdminTier: boolean/.test(revokeFn) && revokeFn.includes('p_admin_member_id: actorMemberId'));
check('listInvitations passes the viewer id down', /listInvitations\(tenantId: string, viewerMemberId\?: string\)/.test(service) && service.includes('listInvitationsWithNames(tenantId, viewerMemberId)'));

const repo = read('src/features/invitations/invitation.repository.ts');
check('repository sets invited_by_me from the pure helper and adds no inviter id field',
  repo.includes('invited_by_me: isInvitedByViewer(r.invited_by, viewerMemberId)') && !/invited_by_id|inviter_id/.test(repo));

const inviteRoute = read('app/api/invitations/route.ts');
check('POST /api/invitations uses requireRole(LEADER); GET still ADMIN',
  /const requireAdmin = requireRole\('ADMIN'\)/.test(inviteRoute) && /const requireLeader = requireRole\('LEADER'\)/.test(inviteRoute)
  && /export const GET[\s\S]{0,120}requireAdmin\(/.test(inviteRoute) && /export const POST[\s\S]{0,120}requireLeader\(/.test(inviteRoute));
check('POST passes callerIsAdminTier: isAdminTier(ctx.role)', inviteRoute.includes('callerIsAdminTier: isAdminTier(ctx.role)'));
check('POST maps FORBIDDEN_SCOPE to 403 with the DIP message',
  inviteRoute.includes("errorResponse('FORBIDDEN_SCOPE', 'You can invite Member and Leader roles only.', 403)"));
check('GET passes ctx.memberId to listInvitations', inviteRoute.includes('listInvitations(ctx.tenantId, ctx.memberId)'));

const revokeRoute = read('app/api/invitations/[id]/revoke/route.ts');
check('revoke route uses requireRole(LEADER) and passes isAdminTier(ctx.role)',
  /requireRole\('LEADER'\)/.test(revokeRoute) && !/requireRole\('ADMIN'\)/.test(revokeRoute)
  && revokeRoute.includes('revokeInvitation(ctx.tenantId, ctx.memberId, id, isAdminTier(ctx.role))'));
check('revoke route maps FORBIDDEN_SCOPE to 403 with the DIP message',
  revokeRoute.includes("errorResponse('FORBIDDEN_SCOPE', 'You can revoke only invitations you sent.', 403)"));

const actions = read('app/admin/invite/actions.ts');
check('server action: getInviterContext allows Leader tier and above, returns callerIsAdminTier; no getAdminContext left',
  actions.includes('getInviterContext') && !actions.includes('getAdminContext') && actions.includes('isLeaderTierOrAbove(role)')
  && actions.includes('callerIsAdminTier: isAdminTier(role)') && actions.includes('callerIsAdminTier: ctx.callerIsAdminTier'));
check('server action maps FORBIDDEN_SCOPE to the DIP message',
  actions.includes("code === 'FORBIDDEN_SCOPE') return { error: 'You can invite Member and Leader roles only.' }"));

const invitePage = read('app/admin/invite/page.tsx');
check('invite page allows Leader tier and filters the role list',
  invitePage.includes('isLeaderTierOrAbove(role)') && invitePage.includes('filterRoleCatalogForInviter(roleCatalog, isAdminTier(role))'));

const listPage = read('app/admin/(shell)/invitations/page.tsx');
check('invitations page: Send invite no longer behind canManage; canManage still Admin tier; viewer id passed',
  !/canManage && \(\s*<a/.test(listPage) && listPage.includes('const canManage = isAdminTier(role)') && listPage.includes('listInvitations(tenantId, memberId)'));

const table = read('app/admin/(shell)/invitations/InvitationsTable.tsx');
check("table: Revoke condition is PENDING and (canManage or invited_by_me)", table.includes("inv.status === 'PENDING' && (canManage || inv.invited_by_me)"));
check('table: actions column shown for canManage or any visible invited_by_me row', table.includes('canManage || visible.some(i => i.invited_by_me)'));
check('table: invitationInvitee still gets canManage (profile link stays Admin tier)', (table.match(/invitationInvitee\(inv, canManage\)/g) ?? []).length === 2);
check('table: no leftover canManage-only revoke gate', !/\{canManage && inv\.status/.test(table) && !/\{canManage && \(\s*<td/.test(table));

const perms = read('src/features/invitations/invitationPermissions.ts');
check('helper has no import statements (safe anywhere)', !/^\s*import\s/m.test(perms));

console.log(`\n${total - failed}/${total} passed`);
process.exit(failed === 0 ? 0 : 1);
