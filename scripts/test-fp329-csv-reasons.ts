/**
 * FP-329: reason columns in the member CSV exports.
 *
 * Part 1: pure builders (formatAbsenceReasonsCell, buildAttendancePercentageExport, buildAttendanceDetailExport,
 *         buildCsv safety for comma / quote / newline / formula cells).
 * Part 2: the REAL getAttendancePercentageReport / getAttendanceReport (service + repository) run against an
 *         in-memory FAKE of the database REST API (global fetch is replaced; no network, no Docker, no database).
 *         A fake is NOT a real database: it checks the logic, the filters the code sends and the paging/chunking,
 *         not the SQL, row-level security or the real client filter syntax.
 * Run: npx tsx scripts/test-fp329-csv-reasons.ts
 */
import { buildCsv } from '../src/features/reports/csv';
import {
  ABSENCE_SEPARATOR,
  NO_REASON_GIVEN,
  buildAttendanceDetailExport,
  buildAttendancePercentageExport,
  formatAbsenceReasonsCell,
} from '../src/features/reports/reportExport';
import { NO_REPORT_REASON } from '../src/features/reports/absenceReasons';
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

const TZ = 'America/Toronto';

// ── Part 1: pure ─────────────────────────────────────────────────────────────
const items = [
  { event_name: 'Mass', start_datetime: '2026-03-01T15:00:00Z', reason: 'Sick' },
  { event_name: 'Retreat', start_datetime: '2026-03-15T15:00:00Z', reason: null },
  { event_name: 'Study', start_datetime: '2026-03-08T15:00:00Z', reason: NO_REPORT_REASON },
];
const snap = JSON.stringify(items);
eq('formatter: newest first, "YYYY-MM-DD Event: reason", joined with " | ", no reason and derived texts',
  formatAbsenceReasonsCell(items, TZ),
  `2026-03-15 Retreat: ${NO_REASON_GIVEN}${ABSENCE_SEPARATOR}2026-03-08 Study: ${NO_REPORT_REASON}${ABSENCE_SEPARATOR}2026-03-01 Mass: Sick`);
eq('formatter: separator is " | " and no-reason text is "(no reason given)"', [ABSENCE_SEPARATOR, NO_REASON_GIVEN], [' | ', '(no reason given)']);
check('formatter: input not mutated', JSON.stringify(items) === snap);
eq('formatter: no absences gives an empty cell', [formatAbsenceReasonsCell([], TZ), formatAbsenceReasonsCell(undefined, TZ)], ['', '']);
eq('formatter: date is in the community zone (04:30Z on the 29th is the 28th in Toronto)',
  formatAbsenceReasonsCell([{ event_name: 'X', start_datetime: '2026-12-29T04:30:00Z', reason: 'r' }], TZ), '2026-12-28 X: r');

const pctRows = [
  { label: 'Al Ng', present: 1, absent: 2, percent: 33.3, absences: items.slice(0, 2) },
  { label: 'Bo Ho', present: 3, absent: 0, percent: 100, absences: [] },
  { label: 'Cy Li', present: 0, absent: 0, percent: null },
];
const member = buildAttendancePercentageExport(pctRows, 'MEMBER', TZ);
eq('MEMBER headers: Absence reasons is the LAST column', member.headers, ['Member', 'Present', 'Absent', 'Percent', 'Absence reasons']);
eq('MEMBER row with absences', member.rows[0], ['Al Ng', 1, 2, '33.3', `2026-03-15 Retreat: ${NO_REASON_GIVEN} | 2026-03-01 Mass: Sick`]);
eq('MEMBER rows without absences have an empty last cell', [member.rows[1][4], member.rows[2][4]], ['', '']);
const group = buildAttendancePercentageExport(pctRows, 'GROUP', TZ);
const community = buildAttendancePercentageExport(pctRows, 'COMMUNITY', TZ);
eq('GROUP headers unchanged', group.headers, ['Group', 'Present', 'Absent', 'Percent']);
eq('COMMUNITY headers unchanged', community.headers, ['Community', 'Present', 'Absent', 'Percent']);
eq('GROUP rows unchanged (4 cells, no reasons even if the field is present)', group.rows[0], ['Al Ng', 1, 2, '33.3']);
eq('COMMUNITY rows unchanged', community.rows.map((r) => r.length), [4, 4, 4]);

const base = { event_name: 'Mass', event_start_datetime: '2026-12-29T04:30:00Z', first_name: 'Al', last_name: 'Ng', self_report_status: null, attendance_status: null };
const detail = buildAttendanceDetailExport([
  { ...base, attendance_status: 'DID_NOT_ATTEND', status: 'DID_NOT_ATTEND', reason: 'Sick' },
  { ...base, attendance_status: 'DID_NOT_ATTEND', status: 'DID_NOT_ATTEND', reason: null },
  { ...base, attendance_status: 'ATTENDED', status: 'ATTENDED', reason: 'should never show' },
  { ...base, status: 'UNRESPONDED', reason: 'should never show' },
  { ...base, status: 'PENDING_CONFIRMATION' },
], TZ);
eq('Detail headers: Reason is the LAST column', detail.headers, ['Event', 'Date', 'Member', 'Self-Report', 'Official Attendance', 'Status', 'Reason']);
eq('Detail Reason: filled only on Did Not Attend rows', detail.rows.map((r) => r[6]), ['Sick', '', '', '', '']);
eq('Detail: the other columns keep their values', detail.rows[2].slice(0, 6), ['Mass', '2026-12-28', 'Al Ng', '', 'ATTENDED', 'Attended']);

// CSV safety (the guard already exists in csv.ts from FP-320; these tests cover reasons specifically).
const csvLines = (rows: (string | null)[][]) => buildCsv(['Reason'], rows).slice(1).split('\r\n');
eq('comma in a reason: quoted', csvLines([['Sick, flu']])[1], '"Sick, flu"');
eq('double quote in a reason: quoted and doubled', csvLines([['He said "no"']])[1], '"He said ""no"""');
eq('line break in a reason: quoted, break kept inside the cell', buildCsv(['Reason'], [['a\nb']]).includes('"a\nb"'), true);
eq('reason starting with =: apostrophe-prefixed', csvLines([['=1+1']])[1], "'=1+1");
eq('reason starting with +: apostrophe-prefixed', csvLines([['+1']])[1], "'+1");
eq('reason starting with -: apostrophe-prefixed', csvLines([['-2']])[1], "'-2");
eq('reason starting with @: apostrophe-prefixed', csvLines([['@SUM(A1)']])[1], "'@SUM(A1)");
const csvDetail = buildCsv(detail.headers, buildAttendanceDetailExport([{ ...base, attendance_status: 'DID_NOT_ATTEND', status: 'DID_NOT_ATTEND', reason: '=HYPERLINK("x")' }], TZ).rows);
check('Detail Reason that is a formula is neutralised in the file', csvDetail.includes(`'=HYPERLINK`) && !csvDetail.includes(',=HYPERLINK'));
const csvMember = buildCsv(member.headers, buildAttendancePercentageExport([
  { label: 'Al', present: 0, absent: 1, percent: 0, absences: [{ event_name: 'M', start_datetime: '2026-03-01T15:00:00Z', reason: '=cmd|x' }] },
], 'MEMBER', TZ).rows);
check('Absence reasons cell starts with the date, so a formula-looking reason inside it cannot start a formula',
  csvMember.includes(',2026-03-01 M: =cmd|x'));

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
  let page = rows.slice(offset, offset + limit);
  // The Detail report embeds the member and the event on each event_attendees row.
  if (path === 'event_attendees' && (url.searchParams.get('select') ?? '').includes('members(')) {
    page = page.map((r) => ({
      ...r,
      members: tables.members.find((m) => m.id === r.member_id) ?? null,
      events: tables.events.find((e) => e.id === r.event_id) ?? null,
    }));
  }
  return json(page);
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
function report(tenant: string, event: string, member: string, reason: string | null, status = 'SELF_REPORTED_NO'): string {
  const id = nid('sr');
  tables.member_attendance_reports.push({ id, tenant_id: tenant, event_id: event, member_id: member, reason, self_report_status: status });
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
  addMember(T1, 'm1'); addMember(T1, 'm2'); addMember(T1, 'm3'); addMember(T1, 'ldr'); addMember(T1, 'gone', true); addMember(T2, 'x1');
  addEvent(T1, 'E1', '2026-03-01T15:00:00Z');                       // m1: said No (member reason)
  addEvent(T1, 'E2', '2026-03-08T15:00:00Z');                       // m1: leader rejected (leader note)
  addEvent(T1, 'E3', '2026-03-15T15:00:00Z');                       // m1: admin override with a note
  addEvent(T1, 'E4', '2026-03-22T15:00:00Z');                       // m1: derived (never reported)
  addEvent(T1, 'E5', '2026-03-23T15:00:00Z');                       // m1: attended
  addEvent(T1, 'E6', '2026-03-24T15:00:00Z');                       // m1: Yes, pending confirmation
  addEvent(T1, 'E7', '2026-03-29T15:00:00Z');                       // m1: '[removed]' reason
  addEvent(T1, 'E8', '2026-04-05T15:00:00Z');                       // m1: reason with formula, comma and quote
  addEvent(T2, 'E10', '2026-03-01T15:00:00Z');                      // another tenant
  for (const e of ['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7', 'E8']) slot(T1, e, 'm1');
  for (const e of ['E1', 'E2']) { slot(T1, e, 'm2'); slot(T1, e, 'm3'); }
  slot(T1, 'E1', 'gone');
  slot(T2, 'E10', 'x1');

  attendance(T1, 'E1', 'm1', 'DID_NOT_ATTEND', 'no_self_report_auto', null, report(T1, 'E1', 'm1', 'Sick'));
  attendance(T1, 'E2', 'm1', 'DID_NOT_ATTEND', 'leader_reject', 'Not there', report(T1, 'E2', 'm1', null, 'SELF_REPORTED_YES'));
  attendance(T1, 'E3', 'm1', 'DID_NOT_ATTEND', 'admin_override', 'Admin fixed', null);
  attendance(T1, 'E5', 'm1', 'ATTENDED', 'leader_confirm', null, report(T1, 'E5', 'm1', null, 'SELF_REPORTED_YES'));
  report(T1, 'E6', 'm1', null, 'SELF_REPORTED_YES');
  attendance(T1, 'E7', 'm1', 'DID_NOT_ATTEND', 'no_self_report_auto', null, report(T1, 'E7', 'm1', '[removed]'));
  attendance(T1, 'E8', 'm1', 'DID_NOT_ATTEND', 'no_self_report_auto', null, report(T1, 'E8', 'm1', '=SUM(1,2) "x"'));
  attendance(T1, 'E1', 'm2', 'DID_NOT_ATTEND', 'no_self_report_auto', null, report(T1, 'E1', 'm2', 'm2 private'));
  attendance(T1, 'E2', 'm2', 'ATTENDED', 'leader_confirm', null, report(T1, 'E2', 'm2', null, 'SELF_REPORTED_YES'));
  attendance(T1, 'E1', 'm3', 'ATTENDED', 'leader_confirm', null, report(T1, 'E1', 'm3', null, 'SELF_REPORTED_YES'));
  attendance(T1, 'E2', 'm3', 'ATTENDED', 'leader_confirm', null, report(T1, 'E2', 'm3', null, 'SELF_REPORTED_YES'));
  attendance(T1, 'E1', 'gone', 'DID_NOT_ATTEND', 'no_self_report_auto', null, report(T1, 'E1', 'gone', 'gone private'));
  attendance(T2, 'E10', 'x1', 'DID_NOT_ATTEND', 'no_self_report_auto', null, report(T2, 'E10', 'x1', 'other tenant reason'));
  tables.assignments.push({ id: nid('as'), tenant_id: T1, member_id: 'm1', leader_member_id: 'ldr', assignment_type: 'LEADER', deleted_at: null });

  // ── Attendance % (MEMBER) ──
  const adminReport = await service.getAttendancePercentageReport(T1, 'admin', 'ADMIN', { ...range, granularity: 'MEMBER' });
  const m1 = adminReport.rows.find((r) => r.key === 'm1');
  const m1Cell = formatAbsenceReasonsCell(m1?.absences, TZ);
  eq('m1: entries newest first with date, event and reason (derived text, "(no reason given)", formula text kept in the data)',
    m1Cell.split(ABSENCE_SEPARATOR),
    [
      '2026-04-05 Event E8: =SUM(1,2) "x"',
      `2026-03-29 Event E7: ${NO_REASON_GIVEN}`,
      `2026-03-22 Event E4: ${NO_REPORT_REASON}`,
      '2026-03-15 Event E3: Admin fixed',
      '2026-03-08 Event E2: Not there',
      '2026-03-01 Event E1: Sick',
    ]);
  for (const row of adminReport.rows) {
    check(`${row.key}: number of absence entries equals the Absent number (${row.absent})`, (row.absences ?? []).length === row.absent,
      `entries ${(row.absences ?? []).length}`);
  }
  check('a removed member has no row, and their reason never appears', !adminReport.rows.some((r) => r.key === 'gone') && !JSON.stringify(adminReport.rows).includes('gone private'));
  check("'[removed]' never appears as text", !JSON.stringify(adminReport.rows).includes('[removed]'));
  check("another member's and another tenant's reasons never reach m1's row", !JSON.stringify(m1).includes('m2 private') && !JSON.stringify(m1).includes('other tenant'));
  eq('m3 (no absences) has an empty list, so an empty cell', [adminReport.rows.find((r) => r.key === 'm3')?.absences, formatAbsenceReasonsCell(adminReport.rows.find((r) => r.key === 'm3')?.absences, TZ)], [[], '']);

  const pctCsv = buildCsv(...(Object.values(buildAttendancePercentageExport(adminReport.rows, 'MEMBER', TZ)) as [string[], (string | number | null)[][]]));
  const m1CsvLine = pctCsv.split('\r\n').find((l) => l.startsWith('m1 Test,'));
  check('end to end: the m1 CSV line has the comma/quote reason quoted and doubled inside one cell',
    !!m1CsvLine && m1CsvLine.includes('"2026-04-05 Event E8: =SUM(1,2) ""x"" | 2026-03-29 Event E7:'), m1CsvLine);

  // threshold filter: reasons only for the rows returned
  const filtered = await service.getAttendancePercentageReport(T1, 'admin', 'ADMIN', { ...range, granularity: 'MEMBER', maxPercent: 20 });
  eq('threshold 20: only the rows returned carry absences', filtered.rows.map((r) => [r.key, (r.absences ?? []).length]), [['m1', 6]]);

  // GROUP / COMMUNITY: byte-identical to the percentage itself, no new field
  tables.assignments.push({ id: nid('as'), tenant_id: T1, member_id: 'm1', group_id: 'g1', assignment_type: 'GROUP', deleted_at: null });
  const groups = [{ id: 'g1', name: 'G1' }];
  const grpRep = await service.getAttendancePercentageReport(T1, 'admin', 'ADMIN', { ...range, granularity: 'GROUP', groups });
  const grpRaw = await service.getAttendancePercentage(T1, 'admin', 'ADMIN', { ...range, granularity: 'GROUP', groups });
  eq('GROUP response rows are identical to getAttendancePercentage (no new field)', JSON.stringify(grpRep.rows), JSON.stringify(grpRaw));
  const comRep = await service.getAttendancePercentageReport(T1, 'admin', 'ADMIN', { ...range, granularity: 'COMMUNITY', communityName: 'Parish' });
  const comRaw = await service.getAttendancePercentage(T1, 'admin', 'ADMIN', { ...range, granularity: 'COMMUNITY', communityName: 'Parish' });
  eq('COMMUNITY response rows are identical to getAttendancePercentage (no new field)', JSON.stringify(comRep.rows), JSON.stringify(comRaw));
  check('GROUP and COMMUNITY rows have no absences key', ![...grpRep.rows, ...comRep.rows].some((r) => 'absences' in r));

  // Leader scope: ldr is assigned m1 only
  const leaderReport = await service.getAttendancePercentageReport(T1, 'ldr', 'LEADER', { ...range, granularity: 'MEMBER' });
  eq('Leader: only the assigned member is listed', leaderReport.rows.map((r) => r.key), ['m1']);
  check("Leader: no reason of an unassigned member (m2) is in the response", !JSON.stringify(leaderReport).includes('m2 private'));
  eq('Leader: assigned member keeps all 6 entries', leaderReport.rows[0].absences?.length, 6);

  // ── Attendance Detail ──
  const det = await service.getAttendanceReport(T1, 'admin', 'ADMIN', { ...range });
  const byKey = new Map(det.map((r) => [`${r.event_id}:${r.member_id}`, r]));
  eq('Detail: reasons on the recorded Did Not Attend rows (resolved by resolveAbsenceReason)',
    ['E1', 'E2', 'E3', 'E7', 'E8'].map((e) => byKey.get(`${e}:m1`)?.reason), ['Sick', 'Not there', 'Admin fixed', null, '=SUM(1,2) "x"']);
  eq('Detail: every non-Did-Not-Attend row has reason null',
    det.filter((r) => r.status !== 'DID_NOT_ATTEND').every((r) => r.reason === null), true);
  eq('Detail: statuses are unchanged (E4 derived slot stays Unresponded with no reason; E6 pending)',
    [byKey.get('E4:m1')?.status, byKey.get('E4:m1')?.reason, byKey.get('E6:m1')?.status, byKey.get('E5:m1')?.status],
    ['UNRESPONDED', null, 'PENDING_CONFIRMATION', 'ATTENDED']);
  check("Detail: another tenant's reason and '[removed]' never appear", !JSON.stringify(det).includes('other tenant') && !JSON.stringify(det).includes('[removed]'));
  const detCsv = buildAttendanceDetailExport(det, TZ);
  eq('Detail CSV: Reason column non-empty only on Did Not Attend rows',
    detCsv.rows.every((r) => r[6] === '' || r[5] === 'Did Not Attend'), true);
  const leaderDet = await service.getAttendanceReport(T1, 'ldr', 'LEADER', { ...range });
  check('Detail, Leader: only assigned members and no unassigned reason', leaderDet.every((r) => r.member_id === 'm1') && !JSON.stringify(leaderDet).includes('m2 private'));

  // ── Batch sizes: 900 events for one member, and 450 members (chunks of 200 members) ──
  reset();
  addMember(T1, 'big');
  for (let e = 0; e < 900; e++) {
    const id = `ev${String(e).padStart(4, '0')}`;
    addEvent(T1, id, '2026-05-01T15:00:00Z'.replace('01', String((e % 28) + 1).padStart(2, '0')), { name: `N${e}` });
    slot(T1, id, 'big');
    attendance(T1, id, 'big', 'DID_NOT_ATTEND', 'no_self_report_auto', null, report(T1, id, 'big', `reason ${e}`));
  }
  const bigRep = await service.getAttendancePercentageReport(T1, 'admin', 'ADMIN', { ...range, granularity: 'MEMBER' });
  const bigRow = bigRep.rows[0];
  check('900 absences for one member: entries equal Absent and each has its own reason',
    bigRow.absent === 900 && (bigRow.absences ?? []).length === 900 && (bigRow.absences ?? []).every((a) => a.reason?.startsWith('reason ')));
  const bigDet = await service.getAttendanceReport(T1, 'admin', 'ADMIN', { ...range });
  check('900 Detail rows: all carry their reason', bigDet.length === 900 && bigDet.every((r) => r.reason?.startsWith('reason ')));

  reset();
  addEvent(T1, 'M1', '2026-05-02T15:00:00Z'); addEvent(T1, 'M2', '2026-05-09T15:00:00Z');
  for (let i = 0; i < 450; i++) {
    const id = `mem${String(i).padStart(4, '0')}`;
    addMember(T1, id);
    slot(T1, 'M1', id); slot(T1, 'M2', id);
    attendance(T1, 'M1', id, 'DID_NOT_ATTEND', 'no_self_report_auto', null, report(T1, 'M1', id, `why ${id}`));
    if (i % 2 === 0) attendance(T1, 'M2', id, 'ATTENDED', 'leader_confirm', null, report(T1, 'M2', id, null, 'SELF_REPORTED_YES'));
    else attendance(T1, 'M2', id, 'DID_NOT_ATTEND', 'leader_reject', `leader ${id}`, report(T1, 'M2', id, null, 'SELF_REPORTED_YES'));
  }
  const manyRep = await service.getAttendancePercentageReport(T1, 'admin', 'ADMIN', { ...range, granularity: 'MEMBER' });
  check('450 members (3 chunks): every member has exactly their Absent number of entries',
    manyRep.rows.length === 450 && manyRep.rows.every((r) => (r.absences ?? []).length === r.absent), `rows ${manyRep.rows.length}`);
  const sample = manyRep.rows.find((r) => r.key === 'mem0301');
  eq('450 members: a member from the third chunk has the right reasons, newest first',
    sample?.absences?.map((a) => [a.event_name, a.reason]), [['Event M2', 'leader mem0301'], ['Event M1', 'why mem0301']]);

  console.log(`\n${total - failed}/${total} passed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
