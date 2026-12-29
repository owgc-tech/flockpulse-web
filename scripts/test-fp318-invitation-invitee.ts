/**
 * FP-318: pure tests, no network, no database (assertLocalDb with allowUnset).
 * Invitations page "Invitee" column: name on accepted rows, no email outside pending rows.
 * Run: npx tsx scripts/test-fp318-invitation-invitee.ts
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { keepInvitationEmailOnlyWhenPending } from '../src/features/invitations/invitationEmail';
import { invitationInvitee } from '../src/features/invitations/invitationInvitee';
import { assertLocalDb } from './lib/assert-local-db';

assertLocalDb(undefined, { allowUnset: true });

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? ` -- ${detail}` : ''}`);
  if (!ok) failed++;
}

const PLACEHOLDER = 'deleted-01c0522a-178b-4f19-a561-0e6789600940@deleted.invalid';
const member = { id: 'm-123', name: 'Ana Lopez' };

// ---- keepInvitationEmailOnlyWhenPending (server side) ----
const rows = [
  { id: 'p', status: 'PENDING', email: 'pending@x.test' },
  { id: 'a', status: 'ACCEPTED', email: 'accepted@x.test' },
  { id: 'r', status: 'REVOKED', email: 'revoked@x.test' },
  { id: 'd', status: 'REVOKED', email: PLACEHOLDER },
  { id: 'u', status: 'SOMETHING_NEW', email: 'unknown@x.test' },
];
const kept = keepInvitationEmailOnlyWhenPending(rows);
check('server: PENDING keeps the email', kept[0].email === 'pending@x.test');
check('server: ACCEPTED email -> empty', kept[1].email === '');
check('server: REVOKED real email -> empty', kept[2].email === '');
check('server: REVOKED removal placeholder -> empty', kept[3].email === '');
check('server: unknown status email -> empty (fail closed)', kept[4].email === '');
check('server: input rows not mutated', rows.map(r => r.email).join() ===
  ['pending@x.test', 'accepted@x.test', 'revoked@x.test', PLACEHOLDER, 'unknown@x.test'].join());
check('server: other fields kept', kept[3].id === 'd' && kept[3].status === 'REVOKED');

// ---- invitationInvitee (what the column shows), Admin (link) and Leader (no link) ----
for (const canLink of [true, false]) {
  const who = canLink ? 'Admin' : 'Leader';

  const pending = invitationInvitee({ status: 'PENDING', email: 'pending@x.test', member: null }, canLink);
  check(`${who}: pending shows the email, no link, not muted`,
    pending.text === 'pending@x.test' && pending.href === null && !pending.muted, JSON.stringify(pending));

  const accepted = invitationInvitee({ status: 'ACCEPTED', email: '', member }, canLink);
  check(`${who}: accepted shows the member name`, accepted.text === 'Ana Lopez' && !accepted.muted, JSON.stringify(accepted));
  check(`${who}: accepted link ${canLink ? 'is the member edit page' : 'is absent'}`,
    accepted.href === (canLink ? '/admin/members/m-123/edit' : null), String(accepted.href));

  const removed = invitationInvitee({ status: 'ACCEPTED', email: PLACEHOLDER, member: null }, canLink);
  check(`${who}: accepted, member removed -> "Removed member", no link, muted`,
    removed.text === 'Removed member' && removed.href === null && removed.muted, JSON.stringify(removed));

  const revoked = invitationInvitee({ status: 'REVOKED', email: '', member: null }, canLink);
  check(`${who}: revoked -> "Not joined", no link, muted`,
    revoked.text === 'Not joined' && revoked.href === null && revoked.muted, JSON.stringify(revoked));

  const revokedPlaceholder = invitationInvitee({ status: 'REVOKED', email: PLACEHOLDER, member: null }, canLink);
  check(`${who}: revoked with placeholder still -> "Not joined"`, revokedPlaceholder.text === 'Not joined');

  // A pending row an Admin just revoked in the browser: status flips to REVOKED in client
  // state, the email is still there. It must show "Not joined" right away.
  const justRevoked = invitationInvitee({ status: 'REVOKED', email: 'pending@x.test', member: null }, canLink);
  check(`${who}: just revoked in the browser (email still in state) -> "Not joined", no email`,
    justRevoked.text === 'Not joined' && !justRevoked.text.includes('@'), JSON.stringify(justRevoked));

  const revokedWithMember = invitationInvitee({ status: 'REVOKED', email: 'x@x.test', member }, canLink);
  check(`${who}: revoked never shows a name or link even if a member is passed`,
    revokedWithMember.text === 'Not joined' && revokedWithMember.href === null);

  const unknown = invitationInvitee({ status: 'SOMETHING_NEW', email: 'u@x.test', member }, canLink);
  check(`${who}: unknown status -> "Not joined" (fail closed)`, unknown.text === 'Not joined' && unknown.href === null);

  const nonPending = [accepted, removed, revoked, revokedPlaceholder, justRevoked, revokedWithMember, unknown];
  check(`${who}: no non-pending result contains "@"`, nonPending.every(r => !r.text.includes('@')));
}

// ---- source scans ----
const root = join(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

const service = read('src/features/invitations/invitation.service.ts');
const listFn = service.slice(service.indexOf('export async function listInvitations('));
check('service: listInvitations() applies keepInvitationEmailOnlyWhenPending',
  listFn.slice(0, listFn.indexOf('\n}')).includes('keepInvitationEmailOnlyWhenPending('));
check('service: old blankAcceptedInvitationEmail is gone', !service.includes('blankAcceptedInvitationEmail'));

const repo = read('src/features/invitations/invitation.repository.ts');
const withNames = repo.slice(repo.indexOf('export async function listInvitationsWithNames('));
const body = withNames.slice(0, withNames.indexOf('\n}\n'));
const lookupStart = body.indexOf(".select('id, user_id, first_name, last_name')");
check('repo: accepted-member lookup exists', lookupStart > 0);
const lookup = body.slice(lookupStart, body.indexOf(': Promise.resolve', lookupStart));
check('repo: lookup filters this tenant', lookup.includes(".eq('tenant_id', tenantId)"));
check('repo: lookup takes active members only', lookup.includes(".is('deleted_at', null)"));
check('repo: lookup matches on the invitation login', lookup.includes(".in('user_id', acceptedUserIds)"));
check('repo: lookup selects no email', !lookup.includes('email'));
check('repo: member set only for ACCEPTED rows', body.includes("member: r.status === 'ACCEPTED' ?"));

const types = read('src/features/invitations/invitation.types.ts');
const displayType = types.slice(types.indexOf('export interface InvitationDisplayRow'));
const displayBody = displayType.slice(0, displayType.indexOf('\n}'));
check('types: InvitationDisplayRow has member', /\bmember: \{ id: string; name: string \} \| null;/.test(displayBody));
check('types: InvitationDisplayRow declares no auth_user_id or user_id',
  !/\bauth_user_id\b/.test(displayBody) && !/\buser_id\b/.test(displayBody));

const table = read('app/admin/(shell)/invitations/InvitationsTable.tsx');
check('table: no "Joined" label left', !table.includes("'Joined'"));
check('table: column heading is Invitee', table.includes('>Invitee</th>') && !table.includes('>Email</th>'));
check('table: first cell goes through invitationInvitee(inv, canManage)', table.includes('invitationInvitee(inv, canManage)'));
check('table: inv.email used only for the pending-only Revoke dialog',
  (table.match(/inv\.email/g) ?? []).length === 1 && table.includes('handleRevoke(inv.id, inv.email)'));

console.log(`\n${failed === 0 ? 'ALL PASSED' : `${failed} FAILED`} (${total - failed}/${total})`);
process.exit(failed === 0 ? 0 : 1);
