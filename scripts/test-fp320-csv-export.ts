/**
 * FP-320: pure tests for the CSV helper, the export table builders, the community-timezone date
 * helper, the export file name and the export-audit validator. No network, no database
 * (assertLocalDb with allowUnset, as the other pure scripts do).
 * Run: npx tsx scripts/test-fp320-csv-export.ts
 */
import { buildCsv, escapeCsvCell, neutralizeFormula } from '../src/features/reports/csv';
import {
  buildAttendanceDetailExport,
  buildAttendanceMatrixExport,
  buildAttendancePercentageExport,
  buildRsvpDetailExport,
  exportFileName,
} from '../src/features/reports/reportExport';
import { formatEventDate, formatIsoDateInTimeZone } from '../src/lib/dateFormat';
import { validateReportExportAudit } from '../src/features/reports/reportExportAudit.service';
import { assertLocalDb } from './lib/assert-local-db';

// FP-263: pure script, no database; refuses only if a hosted URL is set in the environment.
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

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

// ── csv.ts ───────────────────────────────────────────────────────────────────
eq('plain text is unchanged', escapeCsvCell('Mass'), 'Mass');
eq('comma is quoted', escapeCsvCell('Smith, John'), '"Smith, John"');
eq('quote is doubled and wrapped', escapeCsvCell('say "hi"'), '"say ""hi"""');
eq('LF is quoted', escapeCsvCell('a\nb'), '"a\nb"');
eq('CR inside text is quoted', escapeCsvCell('a\rb'), '"a\rb"');
for (const [name, ch] of [['=', '='], ['+', '+'], ['-', '-'], ['@', '@']] as const) {
  eq(`formula prefix ${name} is neutralized`, neutralizeFormula(`${ch}SUM(A1)`), `'${ch}SUM(A1)`);
}
eq('leading tab is neutralized', neutralizeFormula('\tcmd'), "'\tcmd");
eq('leading CR is neutralized', neutralizeFormula('\rcmd'), "'\rcmd");
eq('leading CR is neutralized and quoted in a cell', escapeCsvCell('\rcmd'), `"'\rcmd"`);
eq('formula with a comma is neutralized then quoted', escapeCsvCell('=A1,B1'), `"'=A1,B1"`);
eq('= in the middle is untouched', neutralizeFormula('a=b'), 'a=b');
eq('number 5 is plain text', escapeCsvCell(5), '5');
eq('negative number is NOT prefixed', escapeCsvCell(-3), '-3');
eq('null is an empty cell', escapeCsvCell(null), '');
eq('undefined is an empty cell', escapeCsvCell(undefined), '');
eq('empty string stays empty', escapeCsvCell(''), '');

const csv = buildCsv(['Member', '=bad'], [['José Álvarez', 1], ['李小龍', null]]);
check('starts with the UTF-8 BOM', csv.startsWith('﻿'));
check('lines end with CRLF', csv.includes('\r\n') && !/[^\r]\n/.test(csv));
eq('header cells are escaped too', csv.split('\r\n')[0], "﻿Member,'=bad");
eq('accented name survives', csv.split('\r\n')[1], 'José Álvarez,1');
eq('non-Latin name survives, null is empty', csv.split('\r\n')[2], '李小龍,');

// ── dateFormat.ts ────────────────────────────────────────────────────────────
eq('2026-12-29T04:30:00Z in Toronto is 2026-12-28', formatIsoDateInTimeZone('2026-12-29T04:30:00Z', 'America/Toronto'), '2026-12-28');
eq('same instant in UTC is 2026-12-29', formatIsoDateInTimeZone('2026-12-29T04:30:00Z', 'UTC'), '2026-12-29');
check('formatEventDate uses the community zone', formatEventDate('2026-12-29T04:30:00Z', 'America/Toronto') !== formatEventDate('2026-12-29T04:30:00Z', 'UTC'));

// ── reportExport.ts ──────────────────────────────────────────────────────────
const TZ = 'America/Toronto';
const rsvp = buildRsvpDetailExport([
  { event_name: 'Mass', event_start_datetime: '2026-12-29T04:30:00Z', first_name: 'Zoë', last_name: 'Lee', rsvp_status: 'NO_RESPONSE', rsvp_reason: null },
  { event_name: 'Mass', event_start_datetime: '2026-12-29T04:30:00Z', first_name: 'Al', last_name: 'Ng', rsvp_status: 'TENTATIVE', rsvp_reason: 'Work, maybe' },
  { event_name: 'Mass', event_start_datetime: '2026-12-29T04:30:00Z', first_name: 'Bo', last_name: 'Ho', rsvp_status: 'YES', rsvp_reason: null },
], TZ);
eq('rsvp headers', rsvp.headers, ['Event', 'Date', 'Member', 'RSVP', 'Reason']);
eq('rsvp row: no response, null reason is empty, Toronto date', rsvp.rows[0], ['Mass', '2026-12-28', 'Zoë Lee', 'No Response', '']);
eq('rsvp row: tentative label and reason', rsvp.rows[1], ['Mass', '2026-12-28', 'Al Ng', 'Tentative', 'Work, maybe']);
eq('rsvp row: YES stays YES', rsvp.rows[2][3], 'YES');

const att = buildAttendanceDetailExport([
  { event_name: 'Mass', event_start_datetime: '2026-12-29T04:30:00Z', first_name: 'Al', last_name: 'Ng', self_report_status: 'SELF_REPORTED_YES', attendance_status: 'ATTENDED', status: 'ATTENDED' },
  { event_name: 'Mass', event_start_datetime: '2026-12-29T04:30:00Z', first_name: 'Bo', last_name: 'Ho', self_report_status: null, attendance_status: null, status: 'PENDING_CONFIRMATION' },
], TZ);
// FP-329: Detail gained a last column, Reason (blank here: no Did Not Attend row).
eq('attendance detail headers', att.headers, ['Event', 'Date', 'Member', 'Self-Report', 'Official Attendance', 'Status', 'Reason']);
eq('attendance detail row with values', att.rows[0], ['Mass', '2026-12-28', 'Al Ng', 'SELF_REPORTED_YES', 'ATTENDED', 'Attended', '']);
eq('attendance detail row with nulls and status label', att.rows[1], ['Mass', '2026-12-28', 'Bo Ho', '', '', 'Pending Confirmation', '']);

const matrix = buildAttendanceMatrixExport({
  years: [2025, 2026],
  rows: [{ first_name: 'Al', last_name: 'Ng', years: [
    { year: 2025, present: 3, absent: 1, percent: 75 },
    { year: 2026, present: 0, absent: 0, percent: null },
  ] }],
});
eq('matrix headers', matrix.headers, ['Member', '2025 Present', '2025 Absent', '2025 %', '2026 Present', '2026 Absent', '2026 %']);
eq('matrix row (percent one decimal, no data empty)', matrix.rows[0], ['Al Ng', 3, 1, '75.0', 0, 0, '']);

const pctMember = buildAttendancePercentageExport([
  { label: 'Al Ng', present: 2, absent: 2, percent: 50 },
  { label: 'No Data', present: 0, absent: 0, percent: null },
], 'MEMBER', TZ);
// FP-329: Member granularity gained a last column, Absence reasons (empty here: no absences were attached).
eq('percentage headers (member)', pctMember.headers, ['Member', 'Present', 'Absent', 'Percent', 'Absence reasons']);
eq('percentage row', pctMember.rows[0], ['Al Ng', 2, 2, '50.0', '']);
eq('percentage row for a member with no data', pctMember.rows[1], ['No Data', 0, 0, '', '']);
eq('percentage first header (group)', buildAttendancePercentageExport([], 'GROUP', TZ).headers[0], 'Group');
eq('percentage first header (community)', buildAttendancePercentageExport([], 'COMMUNITY', TZ).headers[0], 'Community');

eq('exportFileName', exportFileName('attendance-matrix', '2026-12-28'), 'flockpulse-attendance-matrix-2026-12-28.csv');

// ── reportExportAudit.service.ts (validator) ─────────────────────────────────
const good = {
  report_key: 'attendance-percentage', format: 'csv', row_count: 12,
  filters: { date_from: '2026-01-01', date_to: '2026-12-31', granularity: 'GROUP', event_type_ids: [UUID_A, UUID_B] },
};
const ok = validateReportExportAudit(good);
check('good body is accepted', ok.ok);
eq('accepted value keeps only the known fields', ok.ok ? ok.value : null, good);
check('empty filters are accepted', validateReportExportAudit({ report_key: 'rsvp', format: 'csv', row_count: 0, filters: {} }).ok);
check('uuid filters are accepted', validateReportExportAudit({ report_key: 'attendance-detail', format: 'csv', row_count: 1, filters: { event_id: UUID_A, group_id: UUID_B, member_id: UUID_A } }).ok);

function rejects(name: string, body: unknown) {
  check(`rejects: ${name}`, !validateReportExportAudit(body).ok);
}
rejects('non-object body', 'csv');
rejects('unknown report_key', { ...good, report_key: 'secret-report' });
rejects('format other than csv', { ...good, format: 'xlsx' });
rejects('negative row_count', { ...good, row_count: -1 });
rejects('fractional row_count', { ...good, row_count: 1.5 });
rejects('row_count over the cap', { ...good, row_count: 100001 });
rejects('row_count as a string', { ...good, row_count: '5' });
rejects('missing filters', { report_key: 'rsvp', format: 'csv', row_count: 1 });
rejects('filters as an array', { ...good, filters: [] });
rejects('non-UUID id', { ...good, filters: { event_id: 'not-a-uuid' } });
rejects('non-UUID inside event_type_ids', { ...good, filters: { event_type_ids: [UUID_A, 'x'] } });
rejects('more than 50 event_type_ids', { ...good, filters: { event_type_ids: Array(51).fill(UUID_A) } });
rejects('bad date format', { ...good, filters: { date_from: '01/02/2026' } });
rejects('impossible date', { ...good, filters: { date_to: '2026-02-30' } });
rejects('unknown filter key', { ...good, filters: { member_name: 'Al Ng' } });
rejects('free text in a filter value', { ...good, filters: { granularity: 'everyone in the parish' } });
rejects('free text in an id filter', { ...good, filters: { member_id: 'Al Ng' } });

console.log(`\n${total - failed}/${total} passed`);
process.exit(failed === 0 ? 0 : 1);
