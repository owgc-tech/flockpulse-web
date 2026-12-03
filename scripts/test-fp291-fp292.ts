/**
 * FP-291 / FP-292: pure tests, no network, no database (assertLocalDb with allowUnset).
 *  - memberScopeFor() role matrix (fail-closed)
 *  - createGroupAssignment / createLeaderAssignment against a mocked Supabase client
 * The trigger itself is checked with plain SQL against the LOCAL database (see the PR).
 * Run: npx tsx scripts/test-fp291-fp292.ts
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { memberScopeFor } from '../src/features/confirmations/memberScope';
import { createGroupAssignment, createLeaderAssignment } from '../src/features/assignments/service';
import { assertLocalDb } from './lib/assert-local-db';

assertLocalDb(undefined, { allowUnset: true });

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? ` -- ${detail}` : ''}`);
  if (!ok) failed++;
}

// ---- scope helper matrix ----
for (const r of ['ADMIN', 'SR_COORDINATOR', 'COORDINATOR', 'COMMUNITY_SERVANT'] as const) {
  check(`memberScopeFor(${r}) = ALL`, memberScopeFor(r) === 'ALL');
}
for (const r of ['LEADER', 'PASTORAL_LEADER', 'MEMBER'] as const) {
  check(`memberScopeFor(${r}) = ASSIGNED_ONLY`, memberScopeFor(r) === 'ASSIGNED_ONLY');
}
check(
  'memberScopeFor(unknown role) = ASSIGNED_ONLY (fail-closed)',
  memberScopeFor('SOME_FUTURE_ROLE' as never) === 'ASSIGNED_ONLY'
);

// ---- mocked client ----
type Rec = { inserts: unknown[]; memberLookups: Array<{ id?: unknown; tenant_id?: unknown }> };
function mockClient(opts: {
  membersInTenant: string[];
  tenantId: string;
  insertError?: { code?: string; message?: string };
}): { client: SupabaseClient; rec: Rec } {
  const rec: Rec = { inserts: [], memberLookups: [] };
  const client = {
    from(table: string) {
      if (table === 'members') {
        const f: { id?: unknown; tenant_id?: unknown } = {};
        const q = {
          select: () => q,
          eq: (col: 'id' | 'tenant_id', v: unknown) => { f[col] = v; return q; },
          maybeSingle: async () => {
            rec.memberLookups.push({ ...f });
            const ok = f.tenant_id === opts.tenantId && opts.membersInTenant.includes(String(f.id));
            return { data: ok ? { id: f.id } : null, error: null };
          },
        };
        return q;
      }
      // assignments
      return {
        insert: (row: unknown) => {
          rec.inserts.push(row);
          return {
            select: () => ({
              single: async () =>
                opts.insertError
                  ? { data: null, error: opts.insertError }
                  : { data: { id: 'new-assignment' }, error: null },
            }),
          };
        },
      };
    },
  } as unknown as SupabaseClient;
  return { client, rec };
}

async function code(p: Promise<unknown>): Promise<string> {
  try { await p; return 'OK'; } catch (e) { return (e as { code?: string }).code ?? 'THROWN'; }
}

async function main() {
  const T = 'tenant-a';

  let m = mockClient({ membersInTenant: ['m-a'], tenantId: T });
  check('GROUP: member not in tenant -> NOT_FOUND',
    (await code(createGroupAssignment({ tenantId: T, memberId: 'm-b', groupId: 'g' }, m.client))) === 'NOT_FOUND');
  check('GROUP: member not in tenant -> no insert call', m.rec.inserts.length === 0);
  check('GROUP: member lookup filters by id and tenant_id',
    m.rec.memberLookups[0]?.id === 'm-b' && m.rec.memberLookups[0]?.tenant_id === T);

  m = mockClient({ membersInTenant: ['m-a'], tenantId: T });
  check('GROUP: same-tenant member -> OK',
    (await code(createGroupAssignment({ tenantId: T, memberId: 'm-a', groupId: 'g' }, m.client))) === 'OK');
  check('GROUP: same-tenant member -> insert called once', m.rec.inserts.length === 1);

  m = mockClient({ membersInTenant: ['m-a', 'l-a'], tenantId: T });
  check('LEADER: member not in tenant -> NOT_FOUND',
    (await code(createLeaderAssignment({ tenantId: T, memberId: 'm-b', leaderMemberId: 'l-a' }, m.client))) === 'NOT_FOUND');
  check('LEADER: member not in tenant -> no insert call', m.rec.inserts.length === 0);

  m = mockClient({ membersInTenant: ['m-a', 'l-a'], tenantId: T });
  check('LEADER: leader not in tenant -> NOT_FOUND',
    (await code(createLeaderAssignment({ tenantId: T, memberId: 'm-a', leaderMemberId: 'l-b' }, m.client))) === 'NOT_FOUND');
  check('LEADER: leader not in tenant -> no insert call', m.rec.inserts.length === 0);

  m = mockClient({ membersInTenant: ['m-a', 'l-a'], tenantId: T });
  check('LEADER: same-tenant member and leader -> OK',
    (await code(createLeaderAssignment({ tenantId: T, memberId: 'm-a', leaderMemberId: 'l-a' }, m.client))) === 'OK');
  check('LEADER: same-tenant -> insert called once', m.rec.inserts.length === 1);

  const trig = { code: 'P0001', message: 'CROSS_TENANT_ACCESS: group_id x does not belong to tenant y' };
  m = mockClient({ membersInTenant: ['m-a'], tenantId: T, insertError: trig });
  check('GROUP: trigger CROSS_TENANT_ACCESS -> NOT_FOUND',
    (await code(createGroupAssignment({ tenantId: T, memberId: 'm-a', groupId: 'g-other' }, m.client))) === 'NOT_FOUND');
  m = mockClient({ membersInTenant: ['m-a', 'l-a'], tenantId: T, insertError: trig });
  check('LEADER: trigger CROSS_TENANT_ACCESS -> NOT_FOUND',
    (await code(createLeaderAssignment({ tenantId: T, memberId: 'm-a', leaderMemberId: 'l-a' }, m.client))) === 'NOT_FOUND');

  m = mockClient({ membersInTenant: ['m-a'], tenantId: T, insertError: { code: '23505', message: 'dup' } });
  check('GROUP: unique violation still -> DUPLICATE_ASSIGNMENT',
    (await code(createGroupAssignment({ tenantId: T, memberId: 'm-a', groupId: 'g' }, m.client))) === 'DUPLICATE_ASSIGNMENT');
  m = mockClient({ membersInTenant: ['m-a', 'l-a'], tenantId: T, insertError: { code: '23505', message: 'dup' } });
  check('LEADER: unique violation still -> DUPLICATE_ASSIGNMENT',
    (await code(createLeaderAssignment({ tenantId: T, memberId: 'm-a', leaderMemberId: 'l-a' }, m.client))) === 'DUPLICATE_ASSIGNMENT');

  m = mockClient({ membersInTenant: ['m-a'], tenantId: T, insertError: { code: 'XX000', message: 'boom' } });
  check('GROUP: other DB error is not swallowed',
    (await code(createGroupAssignment({ tenantId: T, memberId: 'm-a', groupId: 'g' }, m.client))) === 'XX000');

  console.log(`\n${total - failed}/${total} passed`);
  if (failed) process.exit(1);
}
main();
