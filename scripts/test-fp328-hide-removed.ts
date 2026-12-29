/**
 * FP-328: removed members get no row in the Attendance % Member list.
 *
 * Part 1: pure helpers (removedMemberIds, dropRemovedMemberRows).
 * Part 2: the REAL getAttendancePercentage / getAttendancePercentageReport / getAttendanceMatrixByEventType run
 *         against an in-memory FAKE of the database REST API (global fetch is replaced; no network, no Docker,
 *         no database). A fake is NOT a real database: it checks the logic and the filters the code sends, not
 *         the SQL, row-level security or the real client filter syntax.
 * Run: npx tsx scripts/test-fp328-hide-removed.ts
 */
import { dropRemovedMemberRows, removedMemberIds } from '../src/features/reports/removedMembers';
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
eq('removedMemberIds: only members with deleted_at set',
  [...removedMemberIds([{ id: 'a', deleted_at: null }, { id: 'b', deleted_at: '2026-02-01T00:00:00Z' }, { id: 'c' }])], ['b']);
eq('removedMemberIds: empty lookup gives an empty set', [...removedMemberIds([])], []);
const rows = [{ key: 'a', n: 1 }, { key: 'b', n: 2 }, { key: 'c', n: 3 }, { key: 'z', n: 4 }];
const snap = JSON.stringify(rows);
eq('dropRemovedMemberRows: removed dropped, order kept, id missing from the lookup kept',
  dropRemovedMemberRows(rows, new Set(['b'])).map((r) => r.key), ['a', 'c', 'z']);
eq('dropRemovedMemberRows: nothing removed keeps every row', dropRemovedMemberRows(rows, new Set()).length, 4);
check('dropRemovedMemberRows: input not mutated', JSON.stringify(rows) === snap);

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
  // getGroupMembers embeds the member (members!...!inner): join it, and let "members.<col>" filters apply to it.
  const embeds = path === 'assignments' && (url.searchParams.get('select') ?? '').includes('members!');
  if (embeds) {
    rows = rows
      .map((r) => ({ ...r, members: tables.members.find((m) => m.id === r.member_id) }))
      .filter((r) => r.members);
  }
  for (const [key, value] of url.searchParams) {
    if (['select', 'order', 'offset', 'limit'].includes(key)) continue;
    if (embeds && key.startsWith('members.')) {
      const col = key.slice('members.'.length);
      rows = rows.filter((r) => applyFilter([r.members as Row], col, value).length > 0);
    } else {
      rows = applyFilter(rows, key, value);
    }
  }
  rows = [...rows].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const offset = Number(url.searchParams.get('offset') ?? 0);
  const limit = Math.min(Number(url.searchParams.get('limit') ?? MAX_ROWS), MAX_ROWS);
  return json(rows.slice(offset, offset + limit));
}) as typeof fetch;

const T1 = 't1';
let seq = 0;
const nid = (prefix: string) => `${prefix}-${String(++seq).padStart(6, '0')}`;

async function main() {
  const repo = await import('../src/features/reports/report.repository');
  const service = await import('../src/features/reports/report.service');
  const range = { dateFrom: '2026-01-01', dateTo: '2026-12-31' };

  for (const k of ['events', 'event_attendees', 'attendance', 'member_attendance_reports', 'members', 'assignments']) tables[k] = [];
  // a active; b removed (renamed shell, deleted_at set); c active and the row carries NO deleted_at field at all;
  // d active with no slots; e removed with no slots.
  tables.members.push(
    { id: 'a', tenant_id: T1, first_name: 'Ann', last_name: 'Active', deleted_at: null },
    { id: 'b', tenant_id: T1, first_name: 'Deactivated', last_name: 'User', deleted_at: '2026-02-01T00:00:00Z' },
    { id: 'c', tenant_id: T1, first_name: 'Cy', last_name: 'NoField' },
    { id: 'd', tenant_id: T1, first_name: 'Dee', last_name: 'NoData', deleted_at: null },
    { id: 'e', tenant_id: T1, first_name: 'Self-deleted', last_name: 'User', deleted_at: '2026-02-02T00:00:00Z' },
  );
  for (const [id, start] of [['L1', '2026-03-01T15:00:00Z'], ['L2', '2026-03-08T15:00:00Z']] as const) {
    tables.events.push({ id, tenant_id: T1, name: id, start_datetime: start, event_type_id: 'type-1' });
    effectiveStatus.set(id, 'LOCKED');
    for (const m of ['a', 'b', 'c']) tables.event_attendees.push({ id: nid('ea'), tenant_id: T1, event_id: id, member_id: m });
  }
  const att = (event: string, member: string, status: 'ATTENDED' | 'DID_NOT_ATTEND') =>
    tables.attendance.push({ id: nid('at'), tenant_id: T1, event_id: event, member_id: member, attendance_status: status });
  att('L1', 'a', 'ATTENDED'); att('L2', 'a', 'ATTENDED');
  att('L1', 'b', 'DID_NOT_ATTEND'); att('L2', 'b', 'DID_NOT_ATTEND');
  att('L1', 'c', 'ATTENDED'); att('L2', 'c', 'DID_NOT_ATTEND');
  tables.assignments.push(
    ...['a', 'b', 'c'].map((m) => ({ id: nid('as'), tenant_id: T1, member_id: m, group_id: 'g1', assignment_type: 'GROUP', deleted_at: null })),
  );

  // MEMBER
  const member = await repo.getAttendancePercentage(T1, { ...range, granularity: 'MEMBER' });
  eq('Member list: active members kept, removed member dropped',
    member.map((r) => [r.key, r.present, r.absent, r.percent]), [['a', 2, 0, 100], ['c', 1, 1, 50]]);
  check('a member whose row has no deleted_at field is kept', member.some((r) => r.key === 'c'));
  check('no "Deactivated User" / "Self-deleted User" row and no row for the removed id',
    !member.some((r) => r.key === 'b' || /Deactivated|Self-deleted/.test(r.label)));
  check("the removed member's counts (0 present, 2 absent) appear nowhere in the Member list",
    member.reduce((n, r) => n + r.absent, 0) === 1, `absent total ${member.reduce((n, r) => n + r.absent, 0)}`);
  eq('labels of kept rows are unchanged', member.map((r) => r.label), ['Ann Active', 'Cy NoField']);

  // The threshold filter, "Showing X of Y" and the "no data" list read the returned rows, so they agree.
  const report = await service.getAttendancePercentageReport(T1, 'admin', 'ADMIN', { ...range, granularity: 'MEMBER', maxPercent: 60 });
  eq('threshold 60: only c (50%)', report.rows.map((r) => r.key), ['c']);
  eq('total_with_data counts the visible members only (2, not 3)', report.meta?.total_with_data, 2);
  eq('no-data list: active d only (removed e and the removed member with data are not listed)',
    report.meta?.no_data.items.map((i) => i.key), ['d']);

  // COMMUNITY: unchanged, still includes the removed member's past attendance (3 present, 3 absent).
  const community = await repo.getAttendancePercentage(T1, { ...range, granularity: 'COMMUNITY', communityName: 'Parish' });
  eq('Community total still includes the removed member: 3 present, 3 absent, 50%',
    community.map((r) => [r.present, r.absent, r.percent]), [[3, 3, 50]]);

  // GROUP: untouched code. (getGroupMembers already lists active members only, so b was never in a group total.)
  const group = await repo.getAttendancePercentage(T1, { ...range, granularity: 'GROUP', groups: [{ id: 'g1', name: 'G1' }] });
  eq('Group total unchanged: active members a and c only, 3 present, 1 absent, 75%',
    group.map((r) => [r.key, r.present, r.absent, r.percent]), [['g1', 3, 1, 75]]);

  // YEARLY MATRIX: verify only, not changed by FP-328. Finding: the matrix builds its own member list and
  // does not look at deleted_at, so the removed member still has a row there.
  const matrix = await repo.getAttendanceMatrixByEventType(T1, { eventTypeIds: [] });
  const bRow = matrix.rows.find((r) => r.member_id === 'b');
  check('FINDING (unchanged by this story): the removed member still has a row in the yearly matrix',
    !!bRow && bRow.first_name === 'Deactivated' && bRow.years[0]?.absent === 2);

  console.log(`\n${total - failed}/${total} passed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
