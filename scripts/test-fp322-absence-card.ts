/**
 * FP-322: the absence card on the Attendance % report.
 *
 * Part 1: pure helpers (normalizeReason, resolveAbsenceReason, sortNewestFirst).
 * Part 2: the REAL getAbsenceDetails / getAbsenceDetailsForMember / getAttendancePercentage run against an
 *         in-memory FAKE of the database REST API (global fetch is replaced; no network, no Docker, no
 *         database). A fake is NOT a real database: it checks the logic, the filters the code sends and the
 *         paging, not the SQL, row-level security or the real client filter syntax.
 * Run: npx tsx scripts/test-fp322-absence-card.ts
 */
import { NO_REPORT_REASON, normalizeReason, resolveAbsenceReason, sortNewestFirst } from '../src/features/reports/absenceReasons';
import { assertLocalDb } from './lib/assert-local-db';

// Local address only; no request leaves this process because fetch is replaced below.
process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'test-key';
// FP-263: refuses if the environment points at a hosted database.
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

// ── Part 1: pure helpers ─────────────────────────────────────────────────────
eq('normalizeReason: null', normalizeReason(null), null);
eq('normalizeReason: empty', normalizeReason(''), null);
eq('normalizeReason: spaces only', normalizeReason('   \n\t '), null);
eq('normalizeReason: [removed]', normalizeReason('[removed]'), null);
eq('normalizeReason: [removed] with spaces', normalizeReason('  [removed] '), null);
eq('normalizeReason: real text is trimmed', normalizeReason('  Sick today  '), 'Sick today');
eq('normalizeReason: text that merely contains [removed] is kept', normalizeReason('x [removed] y'), 'x [removed] y');

const none = { derived: false, confirmation_type: null, leader_note: null, self_report_reason: null };
eq('derived absence: fixed text', resolveAbsenceReason({ ...none, derived: true }), { reason: NO_REPORT_REASON, source: 'no_report' });
eq('derived wins even if stray text is present', resolveAbsenceReason({ ...none, derived: true, leader_note: 'x', self_report_reason: 'y' }), { reason: NO_REPORT_REASON, source: 'no_report' });
eq('no_self_report_auto: the member reason', resolveAbsenceReason({ ...none, confirmation_type: 'no_self_report_auto', self_report_reason: ' Sick ' }), { reason: 'Sick', source: 'member' });
eq('no_self_report_auto ignores a leader note', resolveAbsenceReason({ ...none, confirmation_type: 'no_self_report_auto', leader_note: 'n', self_report_reason: 'Sick' }), { reason: 'Sick', source: 'member' });
eq('leader_reject: the leader note', resolveAbsenceReason({ ...none, confirmation_type: 'leader_reject', leader_note: 'Not there' }), { reason: 'Not there', source: 'leader' });
eq('leader_reject without a note: no reason', resolveAbsenceReason({ ...none, confirmation_type: 'leader_reject' }), { reason: null, source: null });
eq('admin_override: the admin note', resolveAbsenceReason({ ...none, confirmation_type: 'admin_override', leader_note: 'Fixed', self_report_reason: 'Own' }), { reason: 'Fixed', source: 'admin' });
eq('admin_override with a blank note falls back to the member reason', resolveAbsenceReason({ ...none, confirmation_type: 'admin_override', leader_note: '  ', self_report_reason: 'Own' }), { reason: 'Own', source: 'member' });
eq('admin_override with nothing usable: no reason', resolveAbsenceReason({ ...none, confirmation_type: 'admin_override', leader_note: '[removed]', self_report_reason: null }), { reason: null, source: null });
eq('recorded absence with [removed] member reason: no reason', resolveAbsenceReason({ ...none, confirmation_type: 'no_self_report_auto', self_report_reason: '[removed]' }), { reason: null, source: null });
eq('leader_confirm (never an absence) gives no reason', resolveAbsenceReason({ ...none, confirmation_type: 'leader_confirm', leader_note: 'x' }), { reason: null, source: null });
eq('unknown confirmation type gives no reason', resolveAbsenceReason({ ...none, confirmation_type: 'other', leader_note: 'x' }), { reason: null, source: null });

const unsorted = [
  { start_datetime: '2026-03-01T10:00:00Z', event_name: 'B' },
  { start_datetime: '2026-03-08T10:00:00Z', event_name: 'Z' },
  { start_datetime: '2026-03-08T10:00:00Z', event_name: 'A' },
  { start_datetime: '2026-02-01T10:00:00Z', event_name: 'C' },
];
const snapshot = JSON.stringify(unsorted);
eq('sortNewestFirst: newest first, ties by name', sortNewestFirst(unsorted).map((i) => i.event_name), ['A', 'Z', 'B', 'C']);
check('sortNewestFirst: input not mutated', JSON.stringify(unsorted) === snapshot);

// ── Part 2: fake database REST API ───────────────────────────────────────────
type Row = Record<string, unknown>;
const MAX_ROWS = 1000;
const tables: Record<string, Row[]> = {};
const effectiveStatus = new Map<string, string>();

function applyFilter(rows: Row[], key: string, value: string): Row[] {
  if (value.startsWith('eq.')) return rows.filter((r) => String(r[key]) === value.slice(3));
  if (value.startsWith('is.null')) return rows.filter((r) => r[key] === null || r[key] === undefined);
  if (value.startsWith('gte.')) return rows.filter((r) => String(r[key]) >= value.slice(4));
  if (value.startsWith('lte.')) return rows.filter((r) => String(r[key]) <= value.slice(4));
  if (value.startsWith('in.(')) {
    const list = value.slice(4, -1).split(',').map((v) => v.replace(/^"|"$/g, ''));
    return rows.filter((r) => list.includes(String(r[key])));
  }
  throw new Error(`fake API: unsupported filter ${key}=${value}`);
}
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

globalThis.fetch = (async (input: unknown, init?: { body?: string }) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url);
  const path = url.pathname.replace('/rest/v1/', '');
  if (path.startsWith('rpc/')) {
    const args = JSON.parse(init?.body ?? '{}') as { p_event_ids: string[] };
    return json(args.p_event_ids.map((id) => ({ event_id: id, effective_status: effectiveStatus.get(id) ?? 'DRAFT' })));
  }
  let rows = tables[path];
  if (!rows) throw new Error(`fake API: unknown table ${path}`);
  for (const [key, value] of url.searchParams) {
    if (['select', 'order', 'offset', 'limit'].includes(key)) continue;
    rows = applyFilter(rows, key, value);
  }
  rows = [...rows].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const offset = Number(url.searchParams.get('offset') ?? 0);
  const limit = Math.min(Number(url.searchParams.get('limit') ?? MAX_ROWS), MAX_ROWS);
  return json(rows.slice(offset, offset + limit));
}) as typeof fetch;

const T1 = 't1';
const T2 = 't2';
let seq = 0;
const nid = (prefix: string) => `${prefix}-${String(++seq).padStart(6, '0')}`;

function reset() {
  for (const k of Object.keys(tables)) delete tables[k];
  for (const k of ['events', 'event_attendees', 'attendance', 'member_attendance_reports', 'members', 'assignments']) tables[k] = [];
  effectiveStatus.clear();
}
function addEvent(tenant: string, id: string, start: string, opts: { status?: string; type?: string; name?: string } = {}) {
  tables.events.push({ id, tenant_id: tenant, name: opts.name ?? `Event ${id}`, start_datetime: start, event_type_id: opts.type ?? 'type-1' });
  effectiveStatus.set(id, opts.status ?? 'LOCKED');
}
function addMember(tenant: string, id: string, deleted = false) {
  tables.members.push({ id, tenant_id: tenant, first_name: id, last_name: 'Test', deleted_at: deleted ? '2026-02-01T00:00:00Z' : null });
}
function slot(tenant: string, event: string, member: string) {
  tables.event_attendees.push({ id: nid('ea'), tenant_id: tenant, event_id: event, member_id: member });
}
function report(tenant: string, event: string, member: string, reason: string | null): string {
  const id = nid('sr');
  tables.member_attendance_reports.push({ id, tenant_id: tenant, event_id: event, member_id: member, reason });
  return id;
}
function attendance(tenant: string, event: string, member: string, status: 'ATTENDED' | 'DID_NOT_ATTEND', type: string, note: string | null, selfReportId: string | null) {
  tables.attendance.push({ id: nid('at'), tenant_id: tenant, event_id: event, member_id: member, attendance_status: status, confirmation_type: type, leader_note: note, self_report_id: selfReportId });
}

async function main() {
  const repo = await import('../src/features/reports/report.repository');
  const service = await import('../src/features/reports/report.service');
  const range = { dateFrom: '2026-01-01', dateTo: '2026-12-31' };

  reset();
  addMember(T1, 'm1'); addMember(T1, 'm2'); addMember(T1, 'ldr'); addMember(T2, 'm3');
  // m1: one absence of each recorded source, one derived, plus rows that must NOT show.
  addEvent(T1, 'E1', '2026-03-01T15:00:00Z');                      // said No: member reason
  addEvent(T1, 'E2', '2026-03-08T15:00:00Z');                      // Yes, leader rejected: leader note
  addEvent(T1, 'E3', '2026-03-15T15:00:00Z');                      // admin override with a note
  addEvent(T1, 'E3b', '2026-03-16T15:00:00Z');                     // admin override, blank note, linked self-report reason
  addEvent(T1, 'E4', '2026-03-22T15:00:00Z');                      // derived: LOCKED, no attendance, no self-report
  addEvent(T1, 'E5', '2026-03-23T15:00:00Z');                      // ATTENDED (must not appear)
  addEvent(T1, 'E6', '2026-03-24T15:00:00Z');                      // Yes pending (must not appear)
  addEvent(T1, 'E7', '2025-01-01T15:00:00Z');                      // outside the date range
  addEvent(T1, 'E8', '2026-04-01T15:00:00Z', { type: 'type-2' });  // other event type
  addEvent(T1, 'E9', '2026-03-29T15:00:00Z');                      // '[removed]' reason
  addEvent(T2, 'E10', '2026-03-01T15:00:00Z');                     // another tenant
  for (const e of ['E1', 'E2', 'E3', 'E3b', 'E4', 'E5', 'E6', 'E7', 'E8', 'E9']) slot(T1, e, 'm1');
  for (const e of ['E1', 'E4']) slot(T1, e, 'm2');
  slot(T2, 'E10', 'm3');

  attendance(T1, 'E1', 'm1', 'DID_NOT_ATTEND', 'no_self_report_auto', null, report(T1, 'E1', 'm1', 'Sick'));
  attendance(T1, 'E2', 'm1', 'DID_NOT_ATTEND', 'leader_reject', 'Not there', report(T1, 'E2', 'm1', null));
  attendance(T1, 'E3', 'm1', 'DID_NOT_ATTEND', 'admin_override', 'Admin fixed', null);
  attendance(T1, 'E3b', 'm1', 'DID_NOT_ATTEND', 'admin_override', '  ', report(T1, 'E3b', 'm1', 'Own reason'));
  attendance(T1, 'E5', 'm1', 'ATTENDED', 'leader_confirm', null, report(T1, 'E5', 'm1', null));
  report(T1, 'E6', 'm1', null); // Yes, pending: self-report row, no attendance row
  attendance(T1, 'E7', 'm1', 'DID_NOT_ATTEND', 'no_self_report_auto', null, report(T1, 'E7', 'm1', 'old'));
  attendance(T1, 'E8', 'm1', 'DID_NOT_ATTEND', 'no_self_report_auto', null, report(T1, 'E8', 'm1', 'other type'));
  attendance(T1, 'E9', 'm1', 'DID_NOT_ATTEND', 'no_self_report_auto', null, report(T1, 'E9', 'm1', '[removed]'));
  attendance(T1, 'E1', 'm2', 'DID_NOT_ATTEND', 'no_self_report_auto', null, report(T1, 'E1', 'm2', 'm2 private reason'));
  attendance(T2, 'E10', 'm3', 'DID_NOT_ATTEND', 'no_self_report_auto', null, report(T2, 'E10', 'm3', 'other tenant reason'));
  tables.assignments.push({ id: nid('as'), tenant_id: T1, member_id: 'm1', leader_member_id: 'ldr', assignment_type: 'LEADER', deleted_at: null });

  const filters = { memberId: 'm1', ...range, eventTypeIds: ['type-1'] };
  const items = await repo.getAbsenceDetails(T1, filters);
  eq('items, newest first, with date, event and reason source',
    items.map((i) => [i.event_id, i.start_datetime.slice(0, 10), i.reason, i.reason_source]),
    [
      ['E9', '2026-03-29', null, null],
      ['E4', '2026-03-22', NO_REPORT_REASON, 'no_report'],
      ['E3b', '2026-03-16', 'Own reason', 'member'],
      ['E3', '2026-03-15', 'Admin fixed', 'admin'],
      ['E2', '2026-03-08', 'Not there', 'leader'],
      ['E1', '2026-03-01', 'Sick', 'member'],
    ]);
  check('event names come from the events table', items.find((i) => i.event_id === 'E1')?.event_name === 'Event E1');
  const ids = items.map((i) => i.event_id);
  check('ATTENDED (E5) and Yes-pending (E6) do not appear', !ids.includes('E5') && !ids.includes('E6'));
  check('outside the date range (E7) and other event type (E8) do not appear', !ids.includes('E7') && !ids.includes('E8'));
  const text = JSON.stringify(items);
  check("another member's and another tenant's reasons never appear", !text.includes('m2 private') && !text.includes('other tenant'));
  check("'[removed]' never shows as text", !text.includes('[removed]'));

  const pct = await repo.getAttendancePercentage(T1, { ...range, eventTypeIds: ['type-1'], granularity: 'MEMBER' });
  const m1 = pct.find((r) => r.key === 'm1');
  check('the number of items equals the Absent figure of getAttendancePercentage', m1?.absent === items.length, `absent ${m1?.absent}, items ${items.length}`);

  const noType = await repo.getAbsenceDetails(T1, { memberId: 'm1', ...range });
  const pctAll = await repo.getAttendancePercentage(T1, { ...range, granularity: 'MEMBER' });
  check('without the event-type filter E8 appears and the count still matches the percentage',
    noType.some((i) => i.event_id === 'E8') && noType.length === pctAll.find((r) => r.key === 'm1')?.absent);

  eq('a member with no absences gets an empty list', await repo.getAbsenceDetails(T1, { memberId: 'ldr', ...range }), []);

  // Service scope check.
  const admin = await service.getAbsenceDetailsForMember(T1, 'someone', 'ADMIN', filters);
  eq('Admin-tier: unrestricted', admin.length, 6);
  const leaderOk = await service.getAbsenceDetailsForMember(T1, 'ldr', 'LEADER', filters);
  eq('Leader asking for an assigned member: allowed', leaderOk.length, 6);
  let code = '';
  try { await service.getAbsenceDetailsForMember(T1, 'ldr', 'LEADER', { ...filters, memberId: 'm2' }); } catch (e) { code = (e as { code?: string }).code ?? 'none'; }
  eq('Leader asking for an unassigned member: FORBIDDEN_SCOPE', code, 'FORBIDDEN_SCOPE');

  // Many events: reads are chunked at 200 ids. 900 locked events, all recorded absences.
  reset();
  addMember(T1, 'big');
  for (let e = 0; e < 900; e++) {
    const id = `ev${String(e).padStart(4, '0')}`;
    addEvent(T1, id, `2026-05-01T15:00:00Z`.replace('01', String((e % 28) + 1).padStart(2, '0')), { name: `N${e}` });
    slot(T1, id, 'big');
    attendance(T1, id, 'big', 'DID_NOT_ATTEND', 'no_self_report_auto', null, report(T1, id, 'big', `reason ${e}`));
  }
  const many = await repo.getAbsenceDetails(T1, { memberId: 'big', ...range });
  const manyPct = await repo.getAttendancePercentage(T1, { ...range, granularity: 'MEMBER' });
  check('900 absences: all items returned, each with its own reason (chunked reads)',
    many.length === 900 && many.every((i) => i.reason !== null && i.reason_source === 'member'), `got ${many.length}`);
  check('900 absences: equals the Absent figure', manyPct[0]?.absent === 900);

  // Beyond the API row cap. The events list inside getEligibleAttendanceRows is read without paging and
  // is not part of this story, so with more than 1000 events in a range BOTH the percentage and the card
  // see the same first 1000. What matters here is that they stay in step.
  for (let e = 900; e < 1100; e++) {
    const id = `ev${String(e).padStart(4, '0')}`;
    addEvent(T1, id, '2026-06-01T15:00:00Z', { name: `N${e}` });
    slot(T1, id, 'big');
    attendance(T1, id, 'big', 'DID_NOT_ATTEND', 'no_self_report_auto', null, report(T1, id, 'big', `reason ${e}`));
  }
  const over = await repo.getAbsenceDetails(T1, { memberId: 'big', ...range });
  const overPct = await repo.getAttendancePercentage(T1, { ...range, granularity: 'MEMBER' });
  check(`1100 events in range: card and percentage still agree (both ${overPct[0]?.absent})`, over.length === overPct[0]?.absent, `items ${over.length}, absent ${overPct[0]?.absent}`);

  console.log(`\n${total - failed}/${total} passed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
