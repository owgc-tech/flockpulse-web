/**
 * FP-331: pure tests for invitationCardLines (the labelled lines of an invitation card) and its agreement with
 * the table's fallbacks and date formatting. No network, no database. Run: npx tsx scripts/test-fp331-invitation-card.ts
 */
import { invitationCardLines } from '../src/features/invitations/invitationCard';
import { invitationInvitee } from '../src/features/invitations/invitationInvitee';
import type { InvitationDisplayRow } from '../src/features/invitations/invitation.types';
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

const INVITED = '2026-11-03T15:20:00Z';
const RESPONDED = '2026-11-05T09:00:00Z';
const d = (iso: string) => new Date(iso).toLocaleDateString();
function row(over: Partial<InvitationDisplayRow>): InvitationDisplayRow {
  return {
    id: 'i1', email: 'ann@example.com', role: 'MEMBER', role_display_name: 'Member', status: 'PENDING',
    group_name: 'Choir', inviter_name: 'Joe Admin', invited_at: INVITED, responded_at: null, member: null, ...over,
  };
}

// The table's cell values, written out the way InvitationsTable.tsx computes them (the reference).
function tableCells(inv: InvitationDisplayRow) {
  return {
    role: inv.role_display_name,
    group: inv.group_name ?? '—',
    inviter: inv.inviter_name,
    invited: new Date(inv.invited_at).toLocaleDateString(),
    responded: inv.responded_at ? new Date(inv.responded_at).toLocaleDateString() : '—',
  };
}
function cardCells(inv: InvitationDisplayRow) {
  const v = Object.fromEntries(invitationCardLines(inv).map((l) => [l.label, l.value]));
  return { role: v['Role'], group: v['Group'], inviter: v['Invited by'], invited: v['Invited'], responded: v['Responded'] };
}

const pending = row({});
eq('pending: lines, labels and order', invitationCardLines(pending), [
  { label: 'Role', value: 'Member' },
  { label: 'Group', value: 'Choir' },
  { label: 'Invited by', value: 'Joe Admin' },
  { label: 'Invited', value: d(INVITED) },
  { label: 'Responded', value: '—' },
]);

const accepted = row({ status: 'ACCEPTED', responded_at: RESPONDED, member: { id: 'm1', name: 'Ann Lee' } });
eq('accepted: responded date uses the table formatting', cardCells(accepted).responded, d(RESPONDED));
eq('accepted: invitee is the member name (same helper the table uses)', invitationInvitee(accepted, true).text, 'Ann Lee');

const revoked = row({ status: 'REVOKED' });
eq('revoked: no responded date shows the dash', cardCells(revoked).responded, '—');
eq('revoked: invitee is "Not joined" and no email', invitationInvitee(revoked, true).text, 'Not joined');

eq('no group shows the dash', cardCells(row({ group_name: null })).group, '—');
eq('empty-string group is kept as is (the table uses ??, not ||)', cardCells(row({ group_name: '' })).group, '');
eq('no responded date shows the dash', cardCells(row({ responded_at: null })).responded, '—');

const removed = row({ status: 'ACCEPTED', responded_at: RESPONDED, member: null, inviter_name: 'Deactivated User' });
eq('removed member: invitee reads "Removed member"', invitationInvitee(removed, true).text, 'Removed member');
eq('removed inviter name is shown as given', cardCells(removed).inviter, 'Deactivated User');
check('removed member: card lines contain no email', !JSON.stringify(invitationCardLines(removed)).includes('example.com'));

for (const [name, inv] of [['pending', pending], ['accepted', accepted], ['revoked', revoked], ['no group', row({ group_name: null })], ['removed', removed]] as const) {
  eq(`card cells equal the table's cells: ${name}`, cardCells(inv), tableCells(inv));
}
check('the helper never returns the email or status (those are the invitee and badge)',
  !JSON.stringify(invitationCardLines(pending)).includes('ann@example.com') && invitationCardLines(pending).length === 5);

console.log(`\n${total - failed}/${total} passed`);
process.exit(failed === 0 ? 0 : 1);
