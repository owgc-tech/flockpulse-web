/**
 * FP-293: pure tests, no network, no database (assertLocalDb with allowUnset).
 * Run: npx tsx scripts/test-fp293.ts
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { shapeMemberForViewer } from '../src/features/members/memberShape';
import { memberDisplayName } from '../src/features/members/memberDisplay';
import { shapeTenantSettingsForViewer } from '../src/features/tenant/settingsShape';
import { keepInvitationEmailOnlyWhenPending } from '../src/features/invitations/invitationEmail';
import { assertLocalDb } from './lib/assert-local-db';

assertLocalDb(undefined, { allowUnset: true });

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? ` -- ${detail}` : ''}`);
  if (!ok) failed++;
}
const keys = (o: object) => Object.keys(o).sort().join(',');

// ---- shapeMemberForViewer ----
const row = {
  id: 'm1', first_name: 'Ana', last_name: 'Lopez', role: 'MEMBER',
  role_catalog_entry_id: null, role_display_name: 'Member', deleted_at: null, created_at: 'x',
};
for (const r of ['ADMIN', 'SR_COORDINATOR', 'COORDINATOR', 'COMMUNITY_SERVANT'] as const) {
  const out = shapeMemberForViewer(row, r) as Record<string, unknown>;
  check(`${r}: full row, no email key`, keys(out) === keys(row) && !('email' in out));
}
for (const r of ['LEADER', 'PASTORAL_LEADER', 'MEMBER', 'SOME_FUTURE_ROLE'] as const) {
  const out = shapeMemberForViewer({ ...row, email: 'leak@x.test', user_id: 'u' }, r as never) as Record<string, unknown>;
  check(`${r}: only id, first_name, last_name`, keys(out) === 'first_name,id,last_name',
    keys(out));
  check(`${r}: no email, user_id or role`, !('email' in out) && !('user_id' in out) && !('role' in out));
}

// ---- shapeTenantSettingsForViewer ----
const settings = {
  id: 't', name: 'Riverside', attendance_window_hours: 24, rsvp_closure_days_default: 0,
  task_assignment_limit: 5, rsvp_nudge_days_1: 7, rsvp_nudge_days_2: 5, rsvp_nudge_days_3: 3,
  logo_url: null as string | null, tagline: null, description: null,
  invite_email_subject: 's', invite_email_body: '<p>b</p>', timezone: 'America/Toronto', created_at: 'x', feedback_enabled: true,
};
for (const r of ['ADMIN', 'SR_COORDINATOR', 'COORDINATOR', 'COMMUNITY_SERVANT'] as const) {
  const out = shapeTenantSettingsForViewer(settings, r) as Record<string, unknown>;
  check(`${r}: sees invite_email_body and timezone`, out.invite_email_body === '<p>b</p>' && out.timezone === 'America/Toronto');
}
for (const r of ['LEADER', 'PASTORAL_LEADER', 'MEMBER', 'SOME_FUTURE_ROLE'] as const) {
  const out = shapeTenantSettingsForViewer(settings, r as never);
  check(`${r}: exactly the six fields (FP-335: feedback_enabled included)`,
    keys(out) === 'feedback_enabled,logo_url,name,rsvp_nudge_days_1,rsvp_nudge_days_2,rsvp_nudge_days_3', keys(out));
}

// ---- keepInvitationEmailOnlyWhenPending (FP-318 renamed it and blanks revoked rows too) ----
const inv = [
  { id: '1', status: 'ACCEPTED', email: 'a@x.test' },
  { id: '2', status: 'PENDING', email: 'b@x.test' },
  { id: '3', status: 'REVOKED', email: 'c@x.test' },
];
const blanked = keepInvitationEmailOnlyWhenPending(inv);
check('ACCEPTED email -> empty string', blanked[0].email === '');
check('PENDING unchanged', blanked[1].email === 'b@x.test');
check('REVOKED email -> empty string (FP-318)', blanked[2].email === '');
check('input rows not mutated', inv[0].email === 'a@x.test');

// ---- memberDisplayName ----
check('first and last', memberDisplayName({ id: 'abcd1234', first_name: 'Ana', last_name: 'Lopez' }) === 'Ana Lopez');
check('trims', memberDisplayName({ id: 'abcd1234', first_name: ' Ana ', last_name: ' ' }) === 'Ana');
check('only first name', memberDisplayName({ id: 'abcd1234', first_name: 'Ana', last_name: null }) === 'Ana');
check('no name -> Member xxxx', memberDisplayName({ id: 'abcd1234', first_name: null, last_name: '' }) === 'Member abcd');
check('ignores an email field',
  memberDisplayName({ id: 'abcd1234', first_name: null, last_name: null, email: 'x@y.test' } as never) === 'Member abcd');

// ---- no email in the member-list selects (source scan) ----
function fnBody(src: string, name: string): string {
  const start = src.indexOf(`export async function ${name}(`);
  if (start < 0) return '';
  const next = src.indexOf('\nexport ', start + 10);
  return src.slice(start, next < 0 ? undefined : next);
}
function selects(body: string): string[] {
  return [...body.matchAll(/\.select\(\s*(?:'([^']*)'|`([^`]*)`)/g)].map(m => m[1] ?? m[2] ?? '');
}
const root = join(__dirname, '..');
const members = readFileSync(join(root, 'src/features/members/service.ts'), 'utf8');
const assignments = readFileSync(join(root, 'src/features/assignments/service.ts'), 'utf8');
for (const fn of ['listMembers', 'getMemberById', 'updateMember']) {
  const s = selects(fnBody(members, fn));
  check(`members/service ${fn}: found a select`, s.length > 0);
  check(`members/service ${fn}: no email in select`, s.every(x => !/\bemail\b/.test(x)), s.join(' | '));
}
for (const fn of ['getMyAssignedMembers', 'getGroupMembers']) {
  const s = selects(fnBody(assignments, fn));
  check(`assignments/service ${fn}: found a select`, s.length > 0);
  check(`assignments/service ${fn}: no email in select`, s.every(x => !/\bemail\b/.test(x)), s.join(' | '));
}
check('updateMember input has no email field', !/export interface UpdateMemberInput[\s\S]*?\n}/.exec(members)![0].includes('email'));
// the caller's own profile may still read email
check('getMyProfile still selects email (own row)', /getMyProfile[\s\S]*?\.select\('[^']*\bemail\b/.test(members));

console.log(`\n${total - failed}/${total} passed`);
if (failed) process.exit(1);
