/**
 * FP-323: members who never self-reported by lock count as absent (derived when the report runs).
 *
 * Part 1: the pure rule (deriveSlotAttendance).
 * Part 2: the REAL repository code (getAttendancePercentage, getAttendanceMatrixByEventType) run against an
 *         in-memory fake of the database REST API (global fetch is replaced; no network, no Docker, no
 *         database). The fake honours eq / in / is / gte / lte filters, order, offset/limit and caps one
 *         response at 1000 rows like supabase/config.toml (max_rows = 1000). This checks the logic and the
 *         paging. It does NOT replace a run against a real local database.
 * Run: npx tsx scripts/test-fp323-unreported-absent.ts
 */
import { deriveSlotAttendance } from '../src/features/reports/derivedAbsence';
import { assertLocalDb } from './lib/assert-local-db';

// The repository reads these when it builds its client; they point at a local address and no request leaves
// this process because fetch is replaced below.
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

// ── Part 1: the pure rule ────────────────────────────────────────────────────
const base = { isLocked: true, hasSelfReport: false, isActiveMember: true };
eq('never reported, locked, active: derived absent', deriveSlotAttendance({ recorded: null, ...base }), { status: 'DID_NOT_ATTEND', derived: true });
eq('recorded ATTENDED is never overridden', deriveSlotAttendance({ recorded: 'ATTENDED', ...base }), { status: 'ATTENDED', derived: false });
eq('recorded DID_NOT_ATTEND stays recorded (not derived)', deriveSlotAttendance({ recorded: 'DID_NOT_ATTEND', ...base }), { status: 'DID_NOT_ATTEND', derived: false });
eq('ATTENDED stays even when locked, unreported flags set', deriveSlotAttendance({ recorded: 'ATTENDED', isLocked: false, hasSelfReport: true, isActiveMember: false }), { status: 'ATTENDED', derived: false });
eq('COMPLETED but not locked: pending', deriveSlotAttendance({ recorded: null, ...base, isLocked: false }), { status: null, derived: false });
eq('Yes self-report waiting for a leader: pending', deriveSlotAttendance({ recorded: null, ...base, hasSelfReport: true }), { status: null, derived: false });
eq('removed member: pending', deriveSlotAttendance({ recorded: null, ...base, isActiveMember: false }), { status: null, derived: false });
eq('not locked and self-reported and removed: pending', deriveSlotAttendance({ recorded: null, isLocked: false, hasSelfReport: true, isActiveMember: false }), { status: null, derived: false });
let everAttended = false;
for (const recorded of [null] as const) for (const isLocked of [true, false]) for (const hasSelfReport of [true, false]) for (const isActiveMember of [true, false]) {
  if (deriveSlotAttendance({ recorded, isLocked, hasSelfReport, isActiveMember }).status === 'ATTENDED') everAttended = true;
}
check('ATTENDED is never derived from an unrecorded slot', !everAttended);

// ── Part 2: fake database REST API ───────────────────────────────────────────
type Row = Record<string, unknown>;
const MAX_ROWS = 1000;
const tables: Record<string, Row[]> = {};
const effectiveStatus = new Map<string, string>(); // event id -> effective status
const requestLog: string[] = [];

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

globalThis.fetch = (async (input: unknown, init?: { method?: string; body?: string }) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url);
  const path = url.pathname.replace('/rest/v1/', '');
  if (path.startsWith('rpc/')) {
    const args = JSON.parse(init?.body ?? '{}') as { p_event_ids: string[] };
    requestLog.push(path);
    return json(args.p_event_ids.map((id) => ({ event_id: id, effective_status: effectiveStatus.get(id) ?? 'DRAFT' })));
  }
  requestLog.push(path);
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
  tables.events = []; tables.event_attendees = []; tables.attendance = [];
  tables.member_attendance_reports = []; tables.members = [];
  effectiveStatus.clear(); requestLog.length = 0;
}
function addEvent(tenant: string, id: string, status: string, start = '2026-03-01T15:00:00Z') {
  tables.events.push({ id, tenant_id: tenant, start_datetime: start, event_type_id: 'type-1' });
  effectiveStatus.set(id, status);
}
function addMember(tenant: string, id: string, first: string, deleted = false) {
  tables.members.push({ id, tenant_id: tenant, first_name: first, last_name: 'Test', deleted_at: deleted ? '2026-02-01T00:00:00Z' : null });
}
function slot(tenant: string, event: string, member: string) {
  tables.event_attendees.push({ id: nid('ea'), tenant_id: tenant, event_id: event, member_id: member });
}
function attendance(tenant: string, event: string, member: string, status: 'ATTENDED' | 'DID_NOT_ATTEND') {
  tables.attendance.push({ id: nid('at'), tenant_id: tenant, event_id: event, member_id: member, attendance_status: status });
}
function selfReport(tenant: string, event: string, member: string) {
  tables.member_attendance_reports.push({ id: nid('sr'), tenant_id: tenant, event_id: event, member_id: member });
}

async function main() {
  const repo = await import('../src/features/reports/report.repository');
  const range = { dateFrom: '2026-01-01', dateTo: '2026-12-31', granularity: 'MEMBER' as const };
  const byKey = (rows: { key: string; present: number; absent: number; percent: number | null }[]) =>
    Object.fromEntries(rows.map((r) => [r.key, [r.present, r.absent, r.percent]]));

  // Scenario: a = ATTENDED row, b = self-reported No (DID_NOT_ATTEND row), c = Yes pending, d = never reported,
  // e = never reported but removed, f = never reported on another tenant's event.
  reset();
  for (const [id, n] of [['a', 'Ann'], ['b', 'Bea'], ['c', 'Cy'], ['d', 'Dee']] as const) addMember(T1, id, n);
  addMember(T1, 'e', 'Eve', true);
  addMember(T2, 'f', 'Fay');
  addEvent(T1, 'L1', 'LOCKED');
  addEvent(T1, 'C1', 'COMPLETED', '2026-03-02T15:00:00Z');
  addEvent(T1, 'X1', 'CANCELLED', '2026-03-03T15:00:00Z');
  addEvent(T2, 'L2', 'LOCKED');
  for (const m of ['a', 'b', 'c', 'd', 'e']) slot(T1, 'L1', m);
  for (const m of ['a', 'd']) slot(T1, 'C1', m);
  slot(T1, 'X1', 'd');
  slot(T2, 'L2', 'f');
  attendance(T1, 'L1', 'a', 'ATTENDED');
  attendance(T1, 'L1', 'b', 'DID_NOT_ATTEND');
  selfReport(T1, 'L1', 'b');
  selfReport(T1, 'L1', 'c'); // Yes, pending: self-report row, no attendance row

  const pct = await repo.getAttendancePercentage(T1, { ...range });
  eq('percentage: only d on the LOCKED event becomes absent; c, e, COMPLETED-open, CANCELLED and other tenant add nothing',
    byKey(pct), { a: [1, 0, 100], b: [0, 1, 0], d: [0, 1, 0] });

  const matrix = await repo.getAttendanceMatrixByEventType(T1, { eventTypeIds: [] });
  const cell = (id: string) => matrix.rows.find((r) => r.member_id === id)?.years[0];
  eq('matrix: same absent counts as the percentage report',
    { a: [cell('a')?.present, cell('a')?.absent], b: [cell('b')?.present, cell('b')?.absent], d: [cell('d')?.present, cell('d')?.absent] },
    { a: [1, 0], b: [0, 1], d: [0, 1] });
  const counted = (id: string) => (matrix.rows.find((r) => r.member_id === id)?.years ?? []).reduce((n, y) => n + y.present + y.absent, 0);
eq('matrix: c (Yes pending) and e (removed) have nothing counted; f (other tenant) is not listed', [counted('c'), counted('e'), matrix.rows.some((r) => r.member_id === 'f')], [0, 0, false]);

  const scoped = await repo.getAttendancePercentage(T1, { ...range, leaderScopedMemberIds: ['a', 'b'] });
  eq('Leader scope that excludes d: d is not added', byKey(scoped), { a: [1, 0, 100], b: [0, 1, 0] });
  const scopedD = await repo.getAttendancePercentage(T1, { ...range, leaderScopedMemberIds: ['d'] });
  eq('Leader scope that includes d: d counts as absent', byKey(scopedD), { d: [0, 1, 0] });

  // Before/after: members with no unreported slots are unchanged (a and b above equal their recorded outcome).
  check('members without unreported slots keep their recorded numbers', byKey(pct).a.join() === '1,0,100' && byKey(pct).b.join() === '0,1,0');

  // The event is only counted as LOCKED when the status says so: the same d slot on a COMPLETED event adds nothing.
  effectiveStatus.set('L1', 'COMPLETED');
  const open = await repo.getAttendancePercentage(T1, { ...range });
  eq('same data while the event is still COMPLETED: d adds nothing', byKey(open), { a: [1, 0, 100], b: [0, 1, 0] });
  effectiveStatus.set('L1', 'LOCKED');

  // Paging: 40 members x 30 locked events = 1200 slots, every slot has an attendance row. A read cut off at
  // the 1000-row cap would turn 200 real ATTENDED rows into derived absences.
  reset();
  for (let m = 0; m < 40; m++) addMember(T1, `m${String(m).padStart(2, '0')}`, `M${m}`);
  for (let e = 0; e < 30; e++) {
    const id = `ev${String(e).padStart(2, '0')}`;
    addEvent(T1, id, 'LOCKED', `2026-04-${String(e + 1).padStart(2, '0')}T15:00:00Z`);
    for (let m = 0; m < 40; m++) {
      const member = `m${String(m).padStart(2, '0')}`;
      slot(T1, id, member);
      attendance(T1, id, member, 'ATTENDED');
    }
  }
  const big = await repo.getAttendancePercentage(T1, { ...range });
  check('paging: 40 members returned', big.length === 40, `got ${big.length}`);
  check('paging: every member is exactly 30 present, 0 absent, 100%', big.every((r) => r.present === 30 && r.absent === 0 && r.percent === 100));
  check('paging: event_attendees and attendance were read in more than one page',
    requestLog.filter((p) => p === 'event_attendees').length >= 2 && requestLog.filter((p) => p === 'attendance').length >= 2,
    JSON.stringify(requestLog.reduce<Record<string, number>>((acc, p) => ({ ...acc, [p]: (acc[p] ?? 0) + 1 }), {})));
  check('paging: no self-report or member lookups were needed', !requestLog.includes('member_attendance_reports'));
  const bigMatrix = await repo.getAttendanceMatrixByEventType(T1, { eventTypeIds: [] });
  check('paging: matrix shows the same exact counts', bigMatrix.rows.length === 40 && bigMatrix.rows.every((r) => r.years[0].present === 30 && r.years[0].absent === 0));

  // Paging for the new reads: more than 1000 self-reports on locked events must still all be seen.
  reset();
  for (let m = 0; m < 40; m++) addMember(T1, `m${String(m).padStart(2, '0')}`, `M${m}`);
  for (let e = 0; e < 30; e++) {
    const id = `ev${String(e).padStart(2, '0')}`;
    addEvent(T1, id, 'LOCKED', `2026-04-${String(e + 1).padStart(2, '0')}T15:00:00Z`);
    for (let m = 0; m < 40; m++) {
      const member = `m${String(m).padStart(2, '0')}`;
      slot(T1, id, member);
      selfReport(T1, id, member); // everyone said Yes, nobody confirmed: all pending, none absent
    }
  }
  const pending = await repo.getAttendancePercentage(T1, { ...range });
  eq('paging: 1200 pending "Yes" self-reports produce no derived absences', pending, []);

  console.log(`\n${total - failed}/${total} passed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
