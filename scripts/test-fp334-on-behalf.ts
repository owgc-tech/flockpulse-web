/**
 * FP-334: a Leader or Admin records attendance for a member who cannot self-report.
 * Run: npx tsx scripts/test-fp334-on-behalf.ts   (local Supabase, after supabase db reset)
 * The pure-helper and absenceReasons checks at the top need no database.
 */

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRFA0NiK7kyqHQ4t6t0p0pWMj0F-PQsf2k3Ke6EzXLo';
process.env.SUPABASE_SERVICE_ROLE_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU';

// FP-263: refuse to run unless the database is on this computer.
import { assertLocalDb } from './lib/assert-local-db';
assertLocalDb();

import { execFileSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'node:fs';
import { recordAttendanceOnBehalf, listPendingOnBehalf } from '../src/features/attendance-on-behalf/attendance-on-behalf.service';
import { validateOnBehalfBody, decideScope, ALREADY_RECORDED_MESSAGE } from '../src/features/attendance-on-behalf/attendance-on-behalf.helpers';
import { submitSelfReport } from '../src/features/self-reports/self-report.service';
import { getPendingSelfReports } from '../src/features/self-reports/self-report.repository';
import { memberScopeFor } from '../src/features/confirmations/memberScope';
import { resolveAbsenceReason } from '../src/features/reports/absenceReasons';

const svc = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const stamp = Date.now();

let passed = 0, failed = 0;
function check(label: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`  PASS  ${label}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? '  -> ' + detail : ''}`); }
}
function must<T>(r: { data: T | null; error: unknown }, what: string): T {
  if (r.error || r.data === null) throw new Error(`${what}: ${JSON.stringify(r.error)}`);
  return r.data;
}
const PSQL = ['exec', '-i', 'supabase_db_flockpulse-web', 'psql', '-U', 'postgres', '-d', 'postgres'];
function psql(sql: string): string {
  return execFileSync('docker', [...PSQL, '-At', '-F', '|', '-v', 'ON_ERROR_STOP=1', '-q'], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}
async function codeOf(p: Promise<unknown>): Promise<string> {
  try { await p; return 'NO_ERROR'; } catch (e) { return (e as { code?: string }).code ?? 'NO_CODE'; }
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const tenants: string[] = [];
type Role = Parameters<typeof recordAttendanceOnBehalf>[2];
const ADMIN_TIER: Role[] = ['ADMIN', 'SR_COORDINATOR', 'COORDINATOR', 'COMMUNITY_SERVANT'];
const HOUR = 3600e3;

async function community(label: string, windowHours = 24) {
  const T = must(await svc.from('tenants').insert({ name: `FP334-${label}-${stamp}` }).select('id').single(), 'tenant').id as string;
  tenants.push(T);
  must(await svc.from('tenants').update({ attendance_window_hours: windowHours }).eq('id', T).select('id'), 'window');
  const etId = must(await svc.from('event_types').insert({ tenant_id: T, name: 'ET', code: 'F' + (stamp % 1000) }).select('id').single(), 'et').id as string;
  const annType = must(await svc.from('event_types').insert({ tenant_id: T, name: 'Ann', code: 'A' + (stamp % 1000), system_key: 'ANNOUNCEMENT' }).select('id').single(), 'ann').id as string;
  const mk = async (first: string, role = 'MEMBER') => {
    const m = must(await svc.from('members').insert({
      tenant_id: T, user_id: crypto.randomUUID(), email: `${first.toLowerCase()}-${stamp}@example.test`, role,
      first_name: first, last_name: `Last${first}`, gender: 'FEMALE', marital_status: 'SINGLE',
    }).select('id').single(), first) as { id: string };
    return m.id;
  };
  const ids: Record<string, string> = {};
  ids.admin = await mk('Adm' + label, 'ADMIN');
  ids.leader = await mk('Ldr' + label, 'LEADER');
  for (const n of ['A', 'B', 'C', 'D', 'E', 'F', 'G']) ids[n] = await mk(n + label);
  // the Leader is assigned to A..E (not F, G)
  for (const n of ['A', 'B', 'C', 'D', 'E']) {
    must(await svc.from('assignments').insert({ tenant_id: T, member_id: ids[n], assignment_type: 'LEADER', leader_member_id: ids.leader }).select('id'), 'assignment');
  }
  // event that ENDED `endedMinutesAgo` minutes ago, one hour long
  const mkEvent = async (name: string, endedMinutesAgo: number, opts: { typeId?: string; status?: string; talkId?: string | null; skip?: string[] } = {}) => {
    const end = Date.now() - endedMinutesAgo * 60e3;
    const e = must(await svc.from('events').insert({
      tenant_id: T, event_type_id: opts.typeId ?? etId, name: `${name}-${stamp}`,
      start_datetime: new Date(end - HOUR).toISOString(), end_datetime: new Date(end).toISOString(),
      location_name: 'Hall', location_address: '1 Main St', target: {}, status: opts.status ?? 'SCHEDULED',
      owner_member_id: ids.admin, guests_allowed: true, talk_id: opts.talkId ?? null,
    }).select('id').single(), name) as { id: string };
    for (const [k, id] of Object.entries(ids)) {
      if (opts.skip?.includes(k)) continue;
      must(await svc.from('event_attendees').upsert({ tenant_id: T, event_id: e.id, member_id: id }, { onConflict: 'event_id,member_id' }).select('event_id'), 'attendee');
    }
    return e.id;
  };
  return { T, ids, etId, annType, mkEvent };
}

const attRow = (T: string, eventId: string, memberId: string) =>
  psql(`SELECT attendance_status||'|'||confirmation_type||'|'||COALESCE(leader_note,'')||'|'||COALESCE(confirmed_by::text,'')||'|'||COALESCE(self_report_id::text,'') FROM attendance WHERE tenant_id='${T}' AND event_id='${eventId}' AND member_id='${memberId}'`);
const attCount = (T: string, eventId: string, memberId: string) =>
  Number(psql(`SELECT count(*) FROM attendance WHERE tenant_id='${T}' AND event_id='${eventId}' AND member_id='${memberId}'`));
const msgOf = async (p: Promise<unknown>): Promise<string> => { try { await p; return 'NO_ERROR'; } catch (e) { return (e as Error).message; } };

function pureChecks() {
  console.log('=== Pure helper: body validation');
  const U1 = '11111111-1111-4111-8111-111111111111', U2 = '22222222-2222-4222-8222-222222222222';
  const good = { event_id: U1, member_id: U2, attendance_status: 'ATTENDED' };
  const v1 = validateOnBehalfBody(good);
  check('ATTENDED without a reason is valid, reason null', v1.ok && v1.value.reason === null);
  const v2 = validateOnBehalfBody({ ...good, attendance_status: 'DID_NOT_ATTEND', reason: '  sick  ' });
  check('DID_NOT_ATTEND with a reason is valid, reason trimmed', v2.ok && v2.value.reason === 'sick');
  check('DID_NOT_ATTEND without a reason is invalid', !validateOnBehalfBody({ ...good, attendance_status: 'DID_NOT_ATTEND' }).ok);
  check('DID_NOT_ATTEND with a blank reason is invalid', !validateOnBehalfBody({ ...good, attendance_status: 'DID_NOT_ATTEND', reason: '   ' }).ok);
  check('1000-character reason is valid, 1001 is not',
    validateOnBehalfBody({ ...good, reason: 'x'.repeat(1000) }).ok && !validateOnBehalfBody({ ...good, reason: 'x'.repeat(1001) }).ok);
  check('bad shapes are invalid: null, array, string, missing ids, non-UUID ids, bad status, non-text reason',
    [null, [], 'x', {}, { ...good, event_id: 'nope' }, { ...good, member_id: 5 }, { ...good, attendance_status: 'MAYBE' }, { ...good, reason: 7 }]
      .every((b) => !validateOnBehalfBody(b).ok));
  console.log('\n=== Pure helper: scope decision');
  const assigned = ['m1', 'm2'];
  for (const role of ['LEADER', 'PASTORAL_LEADER', 'MEMBER'] as Role[]) {
    const scope = memberScopeFor(role);
    check(`${role}: scope is ASSIGNED_ONLY`, scope === 'ASSIGNED_ONLY');
    check(`${role}: assigned member ok, other member and self refused`,
      decideScope({ scope, callerId: 'c', memberId: 'm1', assignedMemberIds: assigned }) === 'OK'
      && decideScope({ scope, callerId: 'c', memberId: 'zz', assignedMemberIds: assigned }) === 'FORBIDDEN_SCOPE'
      && decideScope({ scope, callerId: 'm1', memberId: 'm1', assignedMemberIds: assigned }) === 'FORBIDDEN_SCOPE');
  }
  for (const role of ADMIN_TIER) {
    const scope = memberScopeFor(role);
    check(`${role}: scope is ALL, any member ok, self refused`, scope === 'ALL'
      && decideScope({ scope, callerId: 'c', memberId: 'zz', assignedMemberIds: [] }) === 'OK'
      && decideScope({ scope, callerId: 'c', memberId: 'c', assignedMemberIds: [] }) === 'FORBIDDEN_SCOPE');
  }
  console.log('\n=== absenceReasons: leader_on_behalf');
  const base = { derived: false, self_report_reason: 'ignored' };
  const r1 = resolveAbsenceReason({ ...base, confirmation_type: 'leader_on_behalf', leader_note: ' in hospital ' });
  check('the leader note becomes the reason, source leader', r1.reason === 'in hospital' && r1.source === 'leader');
  const r2 = resolveAbsenceReason({ ...base, confirmation_type: 'leader_on_behalf', leader_note: '  ' });
  check('a blank note gives no reason', r2.reason === null && r2.source === null);
  check('leader_reject still behaves the same', resolveAbsenceReason({ ...base, confirmation_type: 'leader_reject', leader_note: 'x' }).source === 'leader');
}

async function mkRemoved(T: string, first: string) {
  const m = must(await svc.from('members').insert({
    tenant_id: T, user_id: crypto.randomUUID(), email: `${first.toLowerCase()}-${stamp}@example.test`, role: 'MEMBER',
    first_name: first, last_name: `Last${first}`, gender: 'FEMALE', marital_status: 'SINGLE', deleted_at: new Date().toISOString(),
  }).select('id').single(), first) as { id: string };
  return m.id;
}

async function main() {
  pureChecks();

  const one = await community('One');
  const two = await community('Two');
  const three = await community('Three', 1);
  const I = one.ids, I2 = two.ids;
  const E1 = await one.mkEvent('Done1', 120);           // ended 2h ago, window 24h -> COMPLETED
  const E2 = await one.mkEvent('Done2', 180);
  const eNow = await one.mkEvent('Future', -60);         // ends in an hour -> not ended
  const eLocked = await one.mkEvent('Locked', 25 * 60);  // ended 25h ago -> LOCKED
  const eCancelled = await one.mkEvent('Cancelled', 120, { status: 'CANCELLED' });
  const eAnn = await one.mkEvent('Ann', 120, { typeId: one.annType });
  const F1 = await two.mkEvent('TwoDone', 120);

  console.log('\n=== Schema, privileges, migration twice');
  check('CHECK allows leader_on_behalf and the old four; it is the only confirmation_type list check',
    psql(`SELECT count(*) FROM pg_constraint WHERE conrelid='public.attendance'::regclass AND pg_get_constraintdef(oid) LIKE '%leader_on_behalf%' AND pg_get_constraintdef(oid) LIKE '%admin_override%'`) === '1'
    && psql(`SELECT count(*) FROM pg_constraint WHERE conrelid='public.attendance'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%leader_confirm%'`) === '1');
  check('function and trigger exist', psql(`SELECT count(*) FROM pg_proc WHERE proname='record_attendance_on_behalf'`) === '1'
    && psql(`SELECT count(*) FROM pg_trigger WHERE tgname='trigger_block_report_when_attendance_recorded' AND NOT tgisinternal`) === '1');
  const fn = 'public.record_attendance_on_behalf(uuid,uuid,uuid,text,uuid,text)';
  check('anon and authenticated cannot execute it; service_role can',
    psql(`SELECT has_function_privilege('anon','${fn}','EXECUTE') OR has_function_privilege('authenticated','${fn}','EXECUTE')`) === 'f'
    && psql(`SELECT has_function_privilege('service_role','${fn}','EXECUTE')`) === 't');
  const mig = readFileSync('supabase/migrations/20261229000097_leader_on_behalf_attendance.sql', 'utf8');
  let twice = true;
  try { psql(mig); psql(mig); } catch (e) { twice = false; console.log(String(e)); }
  check('the migration applies twice with no error', twice);
  check('...and leaves one constraint and one trigger', psql(`SELECT count(*) FROM pg_constraint WHERE conrelid='public.attendance'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%leader_confirm%'`) === '1'
    && psql(`SELECT count(*) FROM pg_trigger WHERE tgname='trigger_block_report_when_attendance_recorded' AND NOT tgisinternal`) === '1');

  console.log('\n=== Record: happy paths');
  const rA = await recordAttendanceOnBehalf(one.T, I.leader, 'LEADER', { event_id: E1, member_id: I.A, attendance_status: 'ATTENDED' });
  check('Leader records ATTENDED for an assigned member (envelope fields present)', !!rA.attendance_id && rA.version === 1 && !!rA.confirmed_at);
  check('...row: ATTENDED, leader_on_behalf, no note, confirmed_by the leader, no self_report_id', attRow(one.T, E1, I.A) === `ATTENDED|leader_on_behalf||${I.leader}|`);
  const secret = `private-reason-${stamp}`;
  await recordAttendanceOnBehalf(one.T, I.leader, 'LEADER', { event_id: E1, member_id: I.B, attendance_status: 'DID_NOT_ATTEND', reason: secret });
  check('Leader records DID_NOT_ATTEND with a reason: stored as the leader note', attRow(one.T, E1, I.B) === `DID_NOT_ATTEND|leader_on_behalf|${secret}|${I.leader}|`);
  for (const role of ADMIN_TIER) {
    const ev = await one.mkEvent(`Adm-${role}`, 120);
    const r = await recordAttendanceOnBehalf(one.T, I.admin, role, { event_id: ev, member_id: I.F, attendance_status: 'ATTENDED' });
    check(`${role} records for a member who is not assigned to anyone`, !!r.attendance_id && attCount(one.T, ev, I.F) === 1);
  }
  check('no self-report row was created by any of this', Number(psql(`SELECT count(*) FROM member_attendance_reports WHERE tenant_id='${one.T}' AND event_id='${E1}'`)) === 0);

  console.log('\n=== Record: refusals');
  const before = Number(psql(`SELECT count(*) FROM attendance WHERE tenant_id='${one.T}'`));
  check('blank reason on DID_NOT_ATTEND -> VALIDATION_ERROR', (await codeOf(recordAttendanceOnBehalf(one.T, I.leader, 'LEADER', { event_id: E2, member_id: I.C, attendance_status: 'DID_NOT_ATTEND', reason: ' ' }))) === 'VALIDATION_ERROR');
  check('Leader for a member who is not assigned -> FORBIDDEN_SCOPE', (await codeOf(recordAttendanceOnBehalf(one.T, I.leader, 'LEADER', { event_id: E2, member_id: I.F, attendance_status: 'ATTENDED' }))) === 'FORBIDDEN_SCOPE');
  check('PASTORAL_LEADER (same scope as Leader) for an unassigned member -> FORBIDDEN_SCOPE', (await codeOf(recordAttendanceOnBehalf(one.T, I.leader, 'PASTORAL_LEADER', { event_id: E2, member_id: I.G, attendance_status: 'ATTENDED' }))) === 'FORBIDDEN_SCOPE');
  check('a caller cannot record themselves (Leader and Admin)',
    (await codeOf(recordAttendanceOnBehalf(one.T, I.leader, 'LEADER', { event_id: E2, member_id: I.leader, attendance_status: 'ATTENDED' }))) === 'FORBIDDEN_SCOPE'
    && (await codeOf(recordAttendanceOnBehalf(one.T, I.admin, 'ADMIN', { event_id: E2, member_id: I.admin, attendance_status: 'ATTENDED' }))) === 'FORBIDDEN_SCOPE');
  const eSkip = await one.mkEvent('NotInvited', 120, { skip: ['A'] });
  check('member who is not an expected attendee -> FORBIDDEN_SCOPE', (await codeOf(recordAttendanceOnBehalf(one.T, I.admin, 'ADMIN', { event_id: eSkip, member_id: I.A, attendance_status: 'ATTENDED' }))) === 'FORBIDDEN_SCOPE');
  const gone = await mkRemoved(one.T, 'Gone');
  must(await svc.from('event_attendees').upsert({ tenant_id: one.T, event_id: E2, member_id: gone }, { onConflict: 'event_id,member_id' }).select('event_id'), 'removed attendee');
  check('removed member (still on the roster) -> FORBIDDEN_SCOPE', (await codeOf(recordAttendanceOnBehalf(one.T, I.admin, 'ADMIN', { event_id: E2, member_id: gone, attendance_status: 'ATTENDED' }))) === 'FORBIDDEN_SCOPE');
  check('unknown event -> NOT_FOUND', (await codeOf(recordAttendanceOnBehalf(one.T, I.admin, 'ADMIN', { event_id: crypto.randomUUID(), member_id: I.A, attendance_status: 'ATTENDED' }))) === 'NOT_FOUND');
  check('event not yet ended -> SELF_REPORT_NOT_OPEN', (await codeOf(recordAttendanceOnBehalf(one.T, I.admin, 'ADMIN', { event_id: eNow, member_id: I.A, attendance_status: 'ATTENDED' }))) === 'SELF_REPORT_NOT_OPEN');
  check('LOCKED event -> ATTENDANCE_NOT_OPEN', (await codeOf(recordAttendanceOnBehalf(one.T, I.admin, 'ADMIN', { event_id: eLocked, member_id: I.A, attendance_status: 'ATTENDED' }))) === 'ATTENDANCE_NOT_OPEN');
  check('CANCELLED event -> ATTENDANCE_NOT_OPEN', (await codeOf(recordAttendanceOnBehalf(one.T, I.admin, 'ADMIN', { event_id: eCancelled, member_id: I.A, attendance_status: 'ATTENDED' }))) === 'ATTENDANCE_NOT_OPEN');
  check('announcement-type event is refused', (await codeOf(recordAttendanceOnBehalf(one.T, I.admin, 'ADMIN', { event_id: eAnn, member_id: I.A, attendance_status: 'ATTENDED' }))) === 'VALIDATION_ERROR');
  check('another community\'s event -> NOT_FOUND', (await codeOf(recordAttendanceOnBehalf(one.T, I.admin, 'ADMIN', { event_id: F1, member_id: I.A, attendance_status: 'ATTENDED' }))) === 'NOT_FOUND');
  check('another community\'s member (own event) -> FORBIDDEN_SCOPE, nothing written', (await codeOf(recordAttendanceOnBehalf(one.T, I.admin, 'ADMIN', { event_id: E2, member_id: I2.A, attendance_status: 'ATTENDED' }))) === 'FORBIDDEN_SCOPE' && attCount(two.T, F1, I2.A) === 0);
  check('none of the refusals wrote an attendance row', Number(psql(`SELECT count(*) FROM attendance WHERE tenant_id='${one.T}'`)) === before);

  console.log('\n=== Both directions: the exact message');
  const dupMsg = await msgOf(recordAttendanceOnBehalf(one.T, I.leader, 'LEADER', { event_id: E1, member_id: I.A, attendance_status: 'ATTENDED' }));
  check('recording twice -> CONFIRMATION_NOT_ALLOWED with the exact message', dupMsg === ALREADY_RECORDED_MESSAGE && (await codeOf(recordAttendanceOnBehalf(one.T, I.leader, 'LEADER', { event_id: E1, member_id: I.A, attendance_status: 'ATTENDED' }))) === 'CONFIRMATION_NOT_ALLOWED');
  const yes = await submitSelfReport(one.T, I.C, { eventId: E2, selfReportStatus: 'SELF_REPORTED_YES' });
  check('member already self-reported Yes: the Leader is refused with the exact message',
    !!yes.id && (await msgOf(recordAttendanceOnBehalf(one.T, I.leader, 'LEADER', { event_id: E2, member_id: I.C, attendance_status: 'ATTENDED' }))) === ALREADY_RECORDED_MESSAGE && attCount(one.T, E2, I.C) === 0);
  await submitSelfReport(one.T, I.D, { eventId: E2, selfReportStatus: 'SELF_REPORTED_NO', reason: 'travelling' });
  check('member already self-reported No: an Admin is refused with the exact message',
    (await msgOf(recordAttendanceOnBehalf(one.T, I.admin, 'ADMIN', { event_id: E2, member_id: I.D, attendance_status: 'ATTENDED' }))) === ALREADY_RECORDED_MESSAGE);
  for (const [label, status] of [['Yes', 'SELF_REPORTED_YES'], ['No', 'SELF_REPORTED_NO']] as const) {
    let code = '', msg = '';
    try { await submitSelfReport(one.T, I.A, { eventId: E1, selfReportStatus: status, reason: 'x' }); } catch (e) { code = (e as { code?: string }).code ?? ''; msg = (e as Error).message; }
    check(`after a Leader record, the member's ${label} self-report is refused: SELF_REPORT_ALREADY_SUBMITTED + exact message`, code === 'SELF_REPORT_ALREADY_SUBMITTED' && msg === ALREADY_RECORDED_MESSAGE, `${code} ${msg}`);
  }
  check('...and no self-report row was created for that member', Number(psql(`SELECT count(*) FROM member_attendance_reports WHERE member_id='${I.A}' AND event_id='${E1}'`)) === 0);
  // the database trigger itself (the race case): a direct insert after attendance exists
  const trig = await svc.from('member_attendance_reports').insert({ tenant_id: one.T, event_id: E1, member_id: I.A, self_report_status: 'SELF_REPORTED_YES', confirmation_status: 'PENDING_CONFIRMATION' });
  check('the trigger refuses a report insert after attendance exists (ATTENDANCE_ALREADY_RECORDED)', (trig.error?.message ?? '').includes('ATTENDANCE_ALREADY_RECORDED'), JSON.stringify(trig.error));

  console.log('\n=== Older paths still work for other members');
  const conf = await svc.rpc('resolve_leader_confirmation', { p_tenant_id: one.T, p_self_report_id: yes.id, p_leader_member_id: I.leader, p_decision: 'CONFIRM', p_leader_note: null });
  check('Leader confirm of the Yes report works (no unique violation)', !conf.error, JSON.stringify(conf.error));
  check('...attendance row is leader_confirm', attRow(one.T, E2, I.C).startsWith('ATTENDED|leader_confirm|'));
  check('the "No" flow wrote its auto attendance row', attRow(one.T, E2, I.D).startsWith('DID_NOT_ATTEND|no_self_report_auto|'));
  const ov = await svc.rpc('admin_override_attendance', { p_tenant_id: one.T, p_event_id: E1, p_member_id: I.A, p_attendance_status: 'DID_NOT_ATTEND', p_admin_member_id: I.admin, p_reason: 'correction' });
  check('Admin override can still correct a leader_on_behalf row', !ov.error && attRow(one.T, E1, I.A).startsWith('DID_NOT_ATTEND|admin_override|'), JSON.stringify(ov.error));

  console.log('\n=== Audit');
  const aud = psql(`SELECT count(*) FROM audit_logs WHERE tenant_id='${one.T}' AND entity_type='attendance' AND action='leader_on_behalf'`);
  check('one audit entry per record on behalf (Leader x2 and the four Admin-tier roles)', aud === '6', aud);
  check('payload keys are exactly id, event_id, member_id, attendance_status, confirmation_type',
    psql(`SELECT string_agg(DISTINCT k, ',' ORDER BY k) FROM audit_logs, jsonb_object_keys(after_value) k WHERE tenant_id='${one.T}' AND action='leader_on_behalf'`) === 'attendance_status,confirmation_type,event_id,id,member_id');
  check('the reason text is in no leader_on_behalf audit row; no leader_note or name key either',
    Number(psql(`SELECT count(*) FROM audit_logs WHERE action='leader_on_behalf' AND ((COALESCE(before_value::text,'') || COALESCE(after_value::text,'')) ILIKE '%${secret}%' OR after_value::text ~ '(leader_note|first_name|last_name)')`)) === 0);
  check('actor is the leader for the two Leader records', psql(`SELECT count(*) FROM audit_logs WHERE action='leader_on_behalf' AND actor_id='${I.leader}' AND tenant_id='${one.T}'`) === '2');

  console.log('\n=== Talk-linked event');
  const course = must(await svc.from('courses').insert({ tenant_id: one.T, name: 'C', sequence_order: 1 }).select('id').single(), 'course').id;
  const mod = must(await svc.from('modules').insert({ tenant_id: one.T, course_id: course, name: 'M', sequence_order: 1 }).select('id').single(), 'module').id;
  const talk = must(await svc.from('talks').insert({ tenant_id: one.T, module_id: mod, name: 'T', sequence_order: 1, for_single_men: true, for_single_women: true, for_married_men: true, for_married_women: true }).select('id').single(), 'talk').id;
  const eTalk = await one.mkEvent('TalkEvent', 120, { talkId: talk });
  await recordAttendanceOnBehalf(one.T, I.leader, 'LEADER', { event_id: eTalk, member_id: I.A, attendance_status: 'ATTENDED' });
  await recordAttendanceOnBehalf(one.T, I.leader, 'LEADER', { event_id: eTalk, member_id: I.B, attendance_status: 'DID_NOT_ATTEND', reason: 'away' });
  const tc = (m: string) => Number(psql(`SELECT count(*) FROM talk_completions WHERE tenant_id='${one.T}' AND member_id='${m}' AND talk_id='${talk}' AND source='event_attendance' AND source_event_id='${eTalk}'`));
  check('ATTENDED gives a talk completion from this event; DID_NOT_ATTEND gives none', tc(I.A) === 1 && tc(I.B) === 0);
  must(await svc.from('talk_completions').insert({ tenant_id: one.T, member_id: I.E, talk_id: talk, completed_at: new Date().toISOString(), source: 'manual' }).select('id'), 'manual completion');
  await recordAttendanceOnBehalf(one.T, I.leader, 'LEADER', { event_id: eTalk, member_id: I.E, attendance_status: 'DID_NOT_ATTEND', reason: 'away' });
  check('DID_NOT_ATTEND never removes a manual completion', Number(psql(`SELECT count(*) FROM talk_completions WHERE member_id='${I.E}' AND talk_id='${talk}' AND source='manual'`)) === 1);

  console.log('\n=== Grace period boundary (window 1 hour)');
  const J = three.ids;
  const justInside = await three.mkEvent('Inside', 59);    // ended 59 minutes ago
  const justOutside = await three.mkEvent('Outside', 61);  // ended 61 minutes ago
  const notEnded = await three.mkEvent('NotEnded', -30);
  const ok3 = await recordAttendanceOnBehalf(three.T, J.leader, 'LEADER', { event_id: justInside, member_id: J.A, attendance_status: 'ATTENDED' });
  check('59 minutes after the end: recording works', !!ok3.attendance_id);
  check('61 minutes after the end: ATTENDANCE_NOT_OPEN', (await codeOf(recordAttendanceOnBehalf(three.T, J.leader, 'LEADER', { event_id: justOutside, member_id: J.A, attendance_status: 'ATTENDED' }))) === 'ATTENDANCE_NOT_OPEN');
  check('before the event ends: SELF_REPORT_NOT_OPEN', (await codeOf(recordAttendanceOnBehalf(three.T, J.leader, 'LEADER', { event_id: notEnded, member_id: J.A, attendance_status: 'ATTENDED' }))) === 'SELF_REPORT_NOT_OPEN');

  console.log('\n=== Pending list');
  const pEv = await one.mkEvent('PendingEv', 90);
  const keyOf = (rows: { event_id: string; member_id: string }[]) => new Set(rows.map((r) => `${r.event_id}:${r.member_id}`));
  const leaderList = await listPendingOnBehalf(one.T, I.leader, 'LEADER');
  const lk = keyOf(leaderList);
  check('Leader sees a COMPLETED event\'s assigned members with nothing recorded', ['A', 'B', 'C', 'D', 'E'].every((n) => lk.has(`${pEv}:${I[n]}`)));
  check('...but not unassigned members, and not themselves', !lk.has(`${pEv}:${I.F}`) && !lk.has(`${pEv}:${I.G}`) && !lk.has(`${pEv}:${I.leader}`));
  check('...each row has exactly the 8 fields', leaderList.length > 0 && leaderList.every((r) => eq(Object.keys(r).sort(), ['event_end_datetime', 'event_id', 'event_location_name', 'event_name', 'event_start_datetime', 'member_first_name', 'member_id', 'member_last_name'])));
  check('...not-yet-ended, LOCKED, CANCELLED and announcement events are absent', ![eNow, eLocked, eCancelled, eAnn].some((e) => leaderList.some((r) => r.event_id === e)));
  const adminList = await listPendingOnBehalf(one.T, I.admin, 'ADMIN');
  const ak = keyOf(adminList);
  check('Admin tier sees every member (assigned or not), but not themselves', ak.has(`${pEv}:${I.F}`) && ak.has(`${pEv}:${I.G}`) && ak.has(`${pEv}:${I.A}`) && !ak.has(`${pEv}:${I.admin}`));
  check('already-recorded and self-reported members are absent (E1: A, B recorded; E2: C Yes, D No)',
    !ak.has(`${E1}:${I.A}`) && !ak.has(`${E1}:${I.B}`) && !ak.has(`${E2}:${I.C}`) && !ak.has(`${E2}:${I.D}`));
  check('a removed member is absent', !ak.has(`${E2}:${gone}`) && !ak.has(`${pEv}:${gone}`));
  check('another community is absent', !adminList.some((r) => r.event_id === F1));
  const ordered = adminList.every((r, i) => i === 0 || adminList[i - 1].event_end_datetime > r.event_end_datetime
    || (adminList[i - 1].event_end_datetime === r.event_end_datetime && `${adminList[i - 1].member_last_name} ${adminList[i - 1].member_first_name}`.localeCompare(`${r.member_last_name} ${r.member_first_name}`) <= 0));
  check('ordered by event end newest first, then last name, first name', ordered);
  await recordAttendanceOnBehalf(one.T, I.leader, 'LEADER', { event_id: pEv, member_id: I.A, attendance_status: 'ATTENDED' });
  await submitSelfReport(one.T, I.B, { eventId: pEv, selfReportStatus: 'SELF_REPORTED_YES' });
  await submitSelfReport(one.T, I.C, { eventId: pEv, selfReportStatus: 'SELF_REPORTED_NO', reason: 'ill' });
  const after = keyOf(await listPendingOnBehalf(one.T, I.leader, 'LEADER'));
  check('after a record, a Yes and a No self-report those three members leave the list; D and E stay',
    !after.has(`${pEv}:${I.A}`) && !after.has(`${pEv}:${I.B}`) && !after.has(`${pEv}:${I.C}`) && after.has(`${pEv}:${I.D}`) && after.has(`${pEv}:${I.E}`));
  const lonely = await community('Lonely');
  await lonely.mkEvent('X', 90);
  await svc.from('assignments').delete().eq('tenant_id', lonely.T);
  check('a Leader with no assigned members gets an empty list', (await listPendingOnBehalf(lonely.T, lonely.ids.leader, 'LEADER')).length === 0);
  check('a MEMBER-rank caller is scoped like a Leader (assigned only: none here)', (await listPendingOnBehalf(one.T, I.G, 'MEMBER')).length === 0);

  console.log('\n=== Query count does not grow with rows');
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = ((...a: Parameters<typeof fetch>) => { calls++; return realFetch(...a); }) as typeof fetch;
  const small = await community('Small'); await small.mkEvent('S1', 90);
  calls = 0; const smallRows = await listPendingOnBehalf(small.T, small.ids.admin, 'ADMIN'); const smallCalls = calls;
  const big = await community('Big');
  for (let i = 0; i < 6; i++) await big.mkEvent(`B${i}`, 60 + i * 10);
  calls = 0; const bigRows = await listPendingOnBehalf(big.T, big.ids.admin, 'ADMIN'); const bigCalls = calls;
  globalThis.fetch = realFetch;
  check(`${smallRows.length} rows used ${smallCalls} requests; ${bigRows.length} rows used ${bigCalls}`, bigRows.length >= 6 * smallRows.length && bigCalls <= smallCalls + 1, `${smallCalls} vs ${bigCalls}`);

  console.log('\n=== getPendingSelfReports');
  const mine0 = await getPendingSelfReports(one.T, I.E);
  check('E still sees the open events to report on', mine0.some((r) => r.event_id === pEv));
  await recordAttendanceOnBehalf(one.T, I.leader, 'LEADER', { event_id: pEv, member_id: I.E, attendance_status: 'ATTENDED' });
  const mine1 = await getPendingSelfReports(one.T, I.E);
  check('after a record on E\'s behalf, that event leaves E\'s "to report" list and the others stay',
    !mine1.some((r) => r.event_id === pEv) && mine1.some((r) => r.event_id === E1));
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
