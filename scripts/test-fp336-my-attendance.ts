/**
 * FP-336: GET /api/attendance/mine — the caller's own attendance, last 12 months.
 * Run: npx tsx scripts/test-fp336-my-attendance.ts   (local Supabase, after supabase db reset)
 * The pure-helper checks at the top need no database.
 */

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRFA0NiK7kyqHQ4t6t0p0pWMj0F-PQsf2k3Ke6EzXLo';
process.env.SUPABASE_SERVICE_ROLE_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU';

// FP-263: refuse to run unless the database is on this computer.
import { assertLocalDb } from './lib/assert-local-db';
assertLocalDb();

import { createClient } from '@supabase/supabase-js';
import {
  deriveMyAttendanceItem,
  sourceForConfirmationType,
  windowStart,
} from '../src/features/my-attendance/my-attendance.helpers';
import { getMyAttendance } from '../src/features/my-attendance/my-attendance.service';

const svc = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const stamp = Date.now();
const HOUR = 3600e3;
const DAY = 24 * HOUR;
const tenants: string[] = [];

let passed = 0, failed = 0;
function check(label: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`  PASS  ${label}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? '  -> ' + detail : ''}`); }
}
function must<T>(r: { data: T | null; error: unknown }, what: string): T {
  if (r.error || r.data === null) throw new Error(`${what}: ${JSON.stringify(r.error)}`);
  return r.data;
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function pureChecks() {
  console.log('=== Pure helpers');
  const yes = { self_report_status: 'SELF_REPORTED_YES', confirmation_status: 'PENDING_CONFIRMATION' };
  const row = { attendance_status: 'ATTENDED' as const, confirmation_type: 'leader_confirm' };
  check('DRAFT, CANCELLED, SCHEDULED, ACTIVE are excluded',
    ['DRAFT', 'CANCELLED', 'SCHEDULED', 'ACTIVE'].every((s) => deriveMyAttendanceItem({ effectiveStatus: s, attendance: row, selfReport: null }) === null));
  check('an attendance row wins over a self-report',
    eq(deriveMyAttendanceItem({ effectiveStatus: 'LOCKED', attendance: { attendance_status: 'DID_NOT_ATTEND', confirmation_type: 'admin_override' }, selfReport: yes }),
      { status: 'DID_NOT_ATTEND', source: 'ADMIN_RECORDED' }));
  check('Yes on LOCKED, no row -> NOT_CONFIRMED / SELF_REPORTED',
    eq(deriveMyAttendanceItem({ effectiveStatus: 'LOCKED', attendance: null, selfReport: yes }), { status: 'NOT_CONFIRMED', source: 'SELF_REPORTED' }));
  check('Yes on COMPLETED, no row -> PENDING_CONFIRMATION / SELF_REPORTED',
    eq(deriveMyAttendanceItem({ effectiveStatus: 'COMPLETED', attendance: null, selfReport: yes }), { status: 'PENDING_CONFIRMATION', source: 'SELF_REPORTED' }));
  check('nothing on LOCKED -> DID_NOT_ATTEND / NO_REPORT',
    eq(deriveMyAttendanceItem({ effectiveStatus: 'LOCKED', attendance: null, selfReport: null }), { status: 'DID_NOT_ATTEND', source: 'NO_REPORT' }));
  check('nothing on COMPLETED -> not listed',
    deriveMyAttendanceItem({ effectiveStatus: 'COMPLETED', attendance: null, selfReport: null }) === null);
  check('confirmation types map to sources',
    sourceForConfirmationType('leader_confirm') === 'LEADER_CONFIRMED' && sourceForConfirmationType('leader_reject') === 'LEADER_CONFIRMED'
    && sourceForConfirmationType('leader_on_behalf') === 'LEADER_RECORDED' && sourceForConfirmationType('no_self_report_auto') === 'SELF_REPORTED'
    && sourceForConfirmationType('admin_override') === 'ADMIN_RECORDED' && sourceForConfirmationType(null) === null
    && sourceForConfirmationType('other') === null);
  check('window starts one year earlier', windowStart(new Date('2026-12-31T04:00:00Z')).toISOString() === '2025-12-31T04:00:00.000Z');
}

async function community(label: string, windowHours = 24) {
  const T = must(await svc.from('tenants').insert({ name: `FP336-${label}-${stamp}` }).select('id').single(), 'tenant').id as string;
  tenants.push(T);
  must(await svc.from('tenants').update({ attendance_window_hours: windowHours }).eq('id', T).select('id'), 'window');
  const etId = must(await svc.from('event_types').insert({ tenant_id: T, name: 'ET', code: 'F' + (stamp % 1000) }).select('id').single(), 'et').id as string;
  const annType = must(await svc.from('event_types').insert({ tenant_id: T, name: 'Ann', code: 'A' + (stamp % 1000), system_key: 'ANNOUNCEMENT' }).select('id').single(), 'ann').id as string;
  const mk = async (first: string, role = 'MEMBER') => (must(await svc.from('members').insert({
    tenant_id: T, user_id: crypto.randomUUID(), email: `${first.toLowerCase()}-${stamp}@example.test`, role,
    first_name: first, last_name: `Last${first}`, gender: 'FEMALE', marital_status: 'SINGLE',
  }).select('id').single(), first) as { id: string }).id;
  const ids = { admin: await mk('Adm' + label, 'ADMIN'), leader: await mk('Ldr' + label, 'LEADER'), A: await mk('A' + label), B: await mk('B' + label) };
  // An event that ENDED `endedAgoMs` ago (negative = in the future), one hour long; A and B expected.
  const mkEvent = async (name: string, endedAgoMs: number, opts: { typeId?: string; status?: string } = {}) => {
    const end = Date.now() - endedAgoMs;
    const e = must(await svc.from('events').insert({
      tenant_id: T, event_type_id: opts.typeId ?? etId, name: `${name}-${stamp}`,
      start_datetime: new Date(end - HOUR).toISOString(), end_datetime: new Date(end).toISOString(),
      location_name: 'Hall', location_address: '1 Main St', target: {}, status: opts.status ?? 'SCHEDULED',
      owner_member_id: ids.admin, guests_allowed: true,
    }).select('id').single(), name) as { id: string };
    for (const m of [ids.A, ids.B]) {
      must(await svc.from('event_attendees').insert({ tenant_id: T, event_id: e.id, member_id: m }).select('event_id'), 'attendee');
    }
    return e.id;
  };
  return { T, ids, annType, mkEvent };
}

async function selfReport(T: string, eventId: string, memberId: string, yes: boolean, reason: string | null = null) {
  return (must(await svc.from('member_attendance_reports').insert({
    tenant_id: T, event_id: eventId, member_id: memberId,
    self_report_status: yes ? 'SELF_REPORTED_YES' : 'SELF_REPORTED_NO',
    confirmation_status: yes ? 'PENDING_CONFIRMATION' : 'NOT_REQUIRED', reason,
  }).select('id').single(), 'self-report') as { id: string }).id;
}

async function attendance(T: string, eventId: string, memberId: string, status: 'ATTENDED' | 'DID_NOT_ATTEND', type: string,
  extra: { self_report_id?: string; confirmed_by?: string | null; leader_note?: string | null } = {}) {
  must(await svc.from('attendance').insert({
    tenant_id: T, event_id: eventId, member_id: memberId, attendance_status: status, confirmation_type: type,
    self_report_id: extra.self_report_id ?? null, confirmed_by: extra.confirmed_by ?? null, leader_note: extra.leader_note ?? null,
  }).select('id'), `attendance ${type}`);
}

async function main() {
  pureChecks();

  console.log('\n=== Database: listMyAttendance');
  const one = await community('one', 24);
  const other = await community('other', 24);
  const { T, ids } = one;
  const LOCKED = 3 * DAY; // ended 3 days ago, window 24 h -> LOCKED
  const COMPLETED = 2 * HOUR; // ended 2 hours ago -> COMPLETED

  const evConfirm = await one.mkEvent('confirm', LOCKED + 1 * HOUR);
  const srConfirm = await selfReport(T, evConfirm, ids.A, true);
  await attendance(T, evConfirm, ids.A, 'ATTENDED', 'leader_confirm', { self_report_id: srConfirm, confirmed_by: ids.leader });

  const evReject = await one.mkEvent('reject', LOCKED + 2 * HOUR);
  const srReject = await selfReport(T, evReject, ids.A, true, 'FP336-SECRET-REASON');
  await attendance(T, evReject, ids.A, 'DID_NOT_ATTEND', 'leader_reject', { self_report_id: srReject, confirmed_by: ids.leader, leader_note: 'FP336-SECRET-NOTE' });

  const evBehalf = await one.mkEvent('behalf', LOCKED + 3 * HOUR);
  await attendance(T, evBehalf, ids.A, 'DID_NOT_ATTEND', 'leader_on_behalf', { confirmed_by: ids.leader, leader_note: 'FP336-SECRET-NOTE' });

  const evNo = await one.mkEvent('no', LOCKED + 4 * HOUR);
  const srNo = await selfReport(T, evNo, ids.A, false, 'FP336-SECRET-REASON');
  await attendance(T, evNo, ids.A, 'DID_NOT_ATTEND', 'no_self_report_auto', { self_report_id: srNo });

  const evAdmin = await one.mkEvent('admin', LOCKED + 5 * HOUR);
  await attendance(T, evAdmin, ids.A, 'ATTENDED', 'admin_override', { confirmed_by: ids.admin, leader_note: 'FP336-SECRET-NOTE' });

  const evYesOpen = await one.mkEvent('yes-open', COMPLETED);
  await selfReport(T, evYesOpen, ids.A, true);
  const evYesLocked = await one.mkEvent('yes-locked', LOCKED + 6 * HOUR);
  await selfReport(T, evYesLocked, ids.A, true);
  const evNothingLocked = await one.mkEvent('nothing-locked', LOCKED + 7 * HOUR);
  const evNothingOpen = await one.mkEvent('nothing-open', COMPLETED + HOUR);

  // Excluded events.
  const evOld = await one.mkEvent('old', 395 * DAY);
  await attendance(T, evOld, ids.A, 'ATTENDED', 'admin_override', { confirmed_by: ids.admin });
  const evCancelled = await one.mkEvent('cancelled', LOCKED, { status: 'CANCELLED' });
  const evFuture = await one.mkEvent('future', -2 * DAY);
  const evAnn = await one.mkEvent('announcement', LOCKED, { typeId: one.annType });
  // Member B's rows on A's events, and an event of the other tenant.
  await attendance(T, evConfirm, ids.B, 'DID_NOT_ATTEND', 'admin_override', { confirmed_by: ids.admin, leader_note: 'FP336-SECRET-NOTE' });
  const evOther = await other.mkEvent('other', LOCKED);
  await attendance(other.T, evOther, other.ids.A, 'ATTENDED', 'admin_override', { confirmed_by: other.ids.admin });

  const result = await getMyAttendance(T, ids.A);
  const by = new Map(result.map((r) => [r.event_id, r]));
  const is = (id: string, status: string, source: string | null) => {
    const r = by.get(id);
    return !!r && r.status === status && r.source === source;
  };
  check('Leader confirmed a Yes -> ATTENDED / LEADER_CONFIRMED', is(evConfirm, 'ATTENDED', 'LEADER_CONFIRMED'));
  check('Leader rejected a Yes -> DID_NOT_ATTEND / LEADER_CONFIRMED', is(evReject, 'DID_NOT_ATTEND', 'LEADER_CONFIRMED'));
  check('Leader recorded on behalf -> LEADER_RECORDED', is(evBehalf, 'DID_NOT_ATTEND', 'LEADER_RECORDED'));
  check('Member reported No -> DID_NOT_ATTEND / SELF_REPORTED', is(evNo, 'DID_NOT_ATTEND', 'SELF_REPORTED'));
  check('Admin override -> ADMIN_RECORDED', is(evAdmin, 'ATTENDED', 'ADMIN_RECORDED'));
  check('Yes on a COMPLETED event -> PENDING_CONFIRMATION', is(evYesOpen, 'PENDING_CONFIRMATION', 'SELF_REPORTED'));
  check('Yes on a LOCKED event, no row -> NOT_CONFIRMED', is(evYesLocked, 'NOT_CONFIRMED', 'SELF_REPORTED'));
  check('Nothing on a LOCKED event -> DID_NOT_ATTEND / NO_REPORT', is(evNothingLocked, 'DID_NOT_ATTEND', 'NO_REPORT'));
  check('Nothing on a COMPLETED event -> not listed', !by.has(evNothingOpen));
  check('13 months ago, CANCELLED, future, Announcement -> not listed',
    ![evOld, evCancelled, evFuture, evAnn].some((id) => by.has(id)));
  check('Member B\'s row on the same event is not returned (A sees their own)', by.get(evConfirm)?.status === 'ATTENDED');
  check('Other tenant\'s event is not returned', !by.has(evOther));
  check('exactly the 9 expected rows', result.length === 9, String(result.length));
  check('newest first', result.every((r, i) => i === 0 || result[i - 1].start_datetime >= r.start_datetime));
  const text = JSON.stringify(result);
  check('no Leader note and no member reason in the response', !text.includes('FP336-SECRET-NOTE') && !text.includes('FP336-SECRET-REASON'));
  const KEYS = ['end_datetime', 'event_id', 'event_name', 'source', 'start_datetime', 'status'];
  check('every item has exactly the six keys', result.every((r) => eq(Object.keys(r).sort(), KEYS)));

  const bResult = await getMyAttendance(T, ids.B);
  check('member B sees only their own rows', bResult.every((r) => r.event_id !== evConfirm || r.source === 'ADMIN_RECORDED'));
  check('a member with no expected events gets []', eq(await getMyAttendance(T, ids.leader), []));
}

main()
  .catch((e) => { console.error('TEST SCRIPT ERROR', e); failed++; })
  .finally(async () => {
    for (const t of tenants) {
      const { error } = await svc.from('tenants').delete().eq('id', t);
      if (error) console.error('cleanup (tenant):', error.message);
    }
    console.log(`\n${passed}/${passed + failed} checks passed${failed ? `  (${failed} FAILED)` : ''}`);
    process.exit(failed === 0 ? 0 : 1);
  });
