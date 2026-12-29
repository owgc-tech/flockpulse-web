/**
 * FP-321: pure tests for the "at or below" filter helpers and the extended export-audit validator.
 * No network, no database (assertLocalDb with allowUnset, as the other pure scripts do).
 * Run: npx tsx scripts/test-fp321-attendance-threshold.ts
 */
import { computeNoDataMembers, filterAtOrBelow, parseMaxPercent } from '../src/features/reports/attendanceThreshold';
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

// ── parseMaxPercent ──────────────────────────────────────────────────────────
eq('empty string means no filter', parseMaxPercent(''), { ok: true, value: undefined });
eq('null means no filter', parseMaxPercent(null), { ok: true, value: undefined });
eq('undefined means no filter', parseMaxPercent(undefined), { ok: true, value: undefined });
eq('"75" is 75', parseMaxPercent('75'), { ok: true, value: 75 });
eq('"75.5" is 75.5', parseMaxPercent('75.5'), { ok: true, value: 75.5 });
eq('"0" is accepted', parseMaxPercent('0'), { ok: true, value: 0 });
eq('"100" is accepted', parseMaxPercent('100'), { ok: true, value: 100 });
for (const bad of ['abc', '-1', '101', '1e2', 'NaN', ' 75', '75 ', '75.', '.5', '100.1', 'Infinity']) {
  const r = parseMaxPercent(bad);
  check(`rejects ${JSON.stringify(bad)} with the message`, !r.ok && r.message === 'max_percent must be a number from 0 to 100');
}

// ── filterAtOrBelow ──────────────────────────────────────────────────────────
const rows = [
  { key: 'a', label: 'Zed', percent: 75.0 },
  { key: 'b', label: 'Amy', percent: 75.1 },
  { key: 'c', label: 'Bob', percent: 0 },
  { key: 'd', label: 'Cat', percent: 100 },
  { key: 'e', label: 'Dan', percent: null },
  { key: 'f', label: 'Abe', percent: 75.0 },
  { key: 'g', label: 'Eve', percent: 20.5 },
];
const snapshot = JSON.stringify(rows);
eq('75 includes 75.0, excludes 75.1 and null; lowest first, ties by label',
  filterAtOrBelow(rows, 75).map((r) => r.key), ['c', 'g', 'f', 'a']);
eq('0 keeps only exactly 0', filterAtOrBelow(rows, 0).map((r) => r.key), ['c']);
eq('100 keeps everyone with data, but not null', filterAtOrBelow(rows, 100).map((r) => r.key), ['c', 'g', 'f', 'a', 'b', 'd']);
eq('null percent is never shown as 0', filterAtOrBelow(rows, 0).some((r) => r.key === 'e'), false);
eq('empty input gives empty output', filterAtOrBelow([], 50), []);
check('input is not mutated', JSON.stringify(rows) === snapshot);
check('returns a new array', filterAtOrBelow(rows, 100) !== rows);

// ── computeNoDataMembers ─────────────────────────────────────────────────────
const scoped = [
  { id: '1', label: 'Zoe' },
  { id: '2', label: 'Al' },
  { id: '3', label: 'Mo' },
];
eq('some have no data (Set), sorted by label', computeNoDataMembers(scoped, new Set(['3'])), [{ key: '2', label: 'Al' }, { key: '1', label: 'Zoe' }]);
eq('some have no data (array)', computeNoDataMembers(scoped, ['1', '2']), [{ key: '3', label: 'Mo' }]);
eq('none lack data', computeNoDataMembers(scoped, ['1', '2', '3']), []);
eq('all lack data', computeNoDataMembers(scoped, []).map((m) => m.key), ['2', '3', '1']);
eq('empty scope gives empty list', computeNoDataMembers([], ['1']), []);
eq('ids with data that are not in scope are ignored', computeNoDataMembers(scoped, ['99']).length, 3);

// ── extended export-audit validator ──────────────────────────────────────────
const base = (filters: unknown) => ({ report_key: 'attendance-percentage', format: 'csv', row_count: 3, filters });
const ok75 = validateReportExportAudit(base({ granularity: 'MEMBER', max_percent: 75 }));
check('accepts max_percent 75', ok75.ok);
eq('stores max_percent 75', ok75.ok ? ok75.value.filters.max_percent : null, 75);
check('accepts max_percent 82.5', validateReportExportAudit(base({ max_percent: 82.5 })).ok);
check('accepts max_percent 0', validateReportExportAudit(base({ max_percent: 0 })).ok);
check('accepts max_percent 100', validateReportExportAudit(base({ max_percent: 100 })).ok);
check('rejects max_percent 101', !validateReportExportAudit(base({ max_percent: 101 })).ok);
check('rejects max_percent -1', !validateReportExportAudit(base({ max_percent: -1 })).ok);
check('rejects max_percent "75" (text)', !validateReportExportAudit(base({ max_percent: '75' })).ok);
check('rejects max_percent NaN', !validateReportExportAudit(base({ max_percent: NaN })).ok);
check('rejects max_percent null', !validateReportExportAudit(base({ max_percent: null })).ok);
check('still rejects unknown filter keys', !validateReportExportAudit(base({ max_pct: 75 })).ok);

console.log(`\n${total - failed}/${total} passed`);
process.exit(failed === 0 ? 0 : 1);
