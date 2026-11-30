/**
 * FP-172 / FP-173: pure billing rules (src/features/billing/billing.state.ts).
 * No network, no database (assertLocalDb with allowUnset, as the other pure scripts do).
 * Run: npx tsx scripts/test-billing-state.ts
 * The same rules are run against the SQL function in scripts/test-fp172-billing-sql.ts (parity).
 */
import {
  BILLING_GATE_ALLOWLIST,
  BILLING_LOCKED_MESSAGE,
  BILLING_READ_ONLY_MESSAGE,
  GRACE_DAYS,
  computeBillingState,
  decideGate,
  isEnforcementDisabled,
  isGateAllowlisted,
  type BillingState,
  type GateDecision,
  type TenantBillingRow,
} from '../src/features/billing/billing.state';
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

const NOW = new Date('2026-12-01T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString();

function row(over: Partial<TenantBillingRow>): TenantBillingRow {
  return {
    billing_status: 'TRIALING',
    trial_ends_at: at(+DAY),
    past_due_since: null,
    billing_override: null,
    billing_override_until: null,
    ...over,
  };
}

// --- computeBillingState
console.log('=== computeBillingState');
const cases: Array<[string, TenantBillingRow | null, BillingState]> = [
  ['missing tenant (null) is LOCKED', null, 'LOCKED'],

  ['ACTIVE is FULL', row({ billing_status: 'ACTIVE' }), 'FULL'],
  ['ACTIVE ignores an old trial end', row({ billing_status: 'ACTIVE', trial_ends_at: at(-30 * DAY) }), 'FULL'],

  ['TRIALING, trial ends tomorrow: FULL', row({ billing_status: 'TRIALING', trial_ends_at: at(+DAY) }), 'FULL'],
  ['TRIALING, trial ends in 1 ms: FULL', row({ billing_status: 'TRIALING', trial_ends_at: at(+1) }), 'FULL'],
  ['TRIALING, trial ends exactly now: READ_ONLY (boundary)', row({ billing_status: 'TRIALING', trial_ends_at: at(0) }), 'READ_ONLY'],
  ['TRIALING, trial ended 1 ms ago: READ_ONLY', row({ billing_status: 'TRIALING', trial_ends_at: at(-1) }), 'READ_ONLY'],
  ['TRIALING, trial ended 40 days ago: READ_ONLY', row({ billing_status: 'TRIALING', trial_ends_at: at(-40 * DAY) }), 'READ_ONLY'],
  ['TRIALING, no trial end at all: READ_ONLY', row({ billing_status: 'TRIALING', trial_ends_at: null }), 'READ_ONLY'],

  ['PAST_DUE, past_due_since NULL: GRACE', row({ billing_status: 'PAST_DUE', past_due_since: null }), 'GRACE'],
  ['PAST_DUE, since now: GRACE', row({ billing_status: 'PAST_DUE', past_due_since: at(0) }), 'GRACE'],
  ['PAST_DUE, since 13 days ago: GRACE', row({ billing_status: 'PAST_DUE', past_due_since: at(-13 * DAY) }), 'GRACE'],
  ['PAST_DUE, since 14 days minus 1 ms: GRACE', row({ billing_status: 'PAST_DUE', past_due_since: at(-14 * DAY + 1) }), 'GRACE'],
  ['PAST_DUE, since exactly 14 days ago: READ_ONLY (boundary)', row({ billing_status: 'PAST_DUE', past_due_since: at(-14 * DAY) }), 'READ_ONLY'],
  ['PAST_DUE, since 14 days plus 1 ms: READ_ONLY', row({ billing_status: 'PAST_DUE', past_due_since: at(-14 * DAY - 1) }), 'READ_ONLY'],
  ['PAST_DUE, since 15 days ago: READ_ONLY', row({ billing_status: 'PAST_DUE', past_due_since: at(-15 * DAY) }), 'READ_ONLY'],

  ['CANCELED is LOCKED', row({ billing_status: 'CANCELED' }), 'LOCKED'],
  ['an unknown status is LOCKED', row({ billing_status: 'WEIRD' as never }), 'LOCKED'],

  // Override: wins over the status while it is set and not ended.
  ['override FULL, no end date, CANCELED underneath: FULL', row({ billing_status: 'CANCELED', billing_override: 'FULL' }), 'FULL'],
  ['override FULL, no end date, trial long over: FULL', row({ trial_ends_at: at(-90 * DAY), billing_override: 'FULL' }), 'FULL'],
  ['override GRACE, no end date: GRACE', row({ billing_status: 'CANCELED', billing_override: 'GRACE' }), 'GRACE'],
  ['override READ_ONLY, no end date, ACTIVE underneath: READ_ONLY', row({ billing_status: 'ACTIVE', billing_override: 'READ_ONLY' }), 'READ_ONLY'],
  ['override LOCKED, no end date, ACTIVE underneath: LOCKED', row({ billing_status: 'ACTIVE', billing_override: 'LOCKED' }), 'LOCKED'],
  ['override FULL ending in the future: FULL', row({ billing_status: 'CANCELED', billing_override: 'FULL', billing_override_until: at(+DAY) }), 'FULL'],
  ['override FULL ending in 1 ms: FULL', row({ billing_status: 'CANCELED', billing_override: 'FULL', billing_override_until: at(+1) }), 'FULL'],
  ['override FULL ending exactly now: expired, falls to CANCELED = LOCKED (boundary)', row({ billing_status: 'CANCELED', billing_override: 'FULL', billing_override_until: at(0) }), 'LOCKED'],
  ['override FULL ended 1 ms ago, trial still running: falls to FULL', row({ billing_override: 'FULL', billing_override_until: at(-1), trial_ends_at: at(+DAY) }), 'FULL'],
  ['override FULL ended yesterday, trial over: falls to READ_ONLY', row({ billing_override: 'FULL', billing_override_until: at(-DAY), trial_ends_at: at(-DAY) }), 'READ_ONLY'],
  ['override LOCKED ended yesterday, ACTIVE: falls to FULL', row({ billing_status: 'ACTIVE', billing_override: 'LOCKED', billing_override_until: at(-DAY) }), 'FULL'],
  ['override unset: the status decides', row({ billing_status: 'ACTIVE', billing_override: null }), 'FULL'],
  ['an end date without an override is ignored (the table forbids it)', row({ billing_status: 'CANCELED', billing_override: null, billing_override_until: at(+DAY) }), 'LOCKED'],
  ['an unknown override value is ignored', row({ billing_status: 'ACTIVE', billing_override: 'BOGUS' as never }), 'FULL'],
];
for (const [name, r, expected] of cases) {
  const got = computeBillingState(r, NOW);
  check(`${name} (got ${got})`, got === expected, `expected ${expected}`);
}
check('GRACE_DAYS is 14', GRACE_DAYS === 14);
check('computeBillingState does not change its input', (() => {
  const r = row({ billing_status: 'PAST_DUE', past_due_since: at(-DAY) });
  const copy = JSON.stringify(r);
  computeBillingState(r, NOW);
  return JSON.stringify(r) === copy;
})());

// --- isEnforcementDisabled
console.log('\n=== isEnforcementDisabled');
const envCases: Array<[string | undefined, string | undefined, boolean]> = [
  ['off', 'production', false],      // production always enforces
  ['off', 'preview', true],
  ['off', 'development', true],
  ['off', undefined, true],          // local and CI
  ['off', '', true],
  [undefined, 'preview', false],     // unset means on
  [undefined, undefined, false],
  [undefined, 'production', false],
  ['', 'preview', false],
  ['on', 'preview', false],
  ['OFF', 'preview', false],         // exact match only
  [' off', 'preview', false],
  ['true', 'preview', false],
  ['off', 'Production', true],       // Vercel always sends lower case; only the exact word 'production' is protected
];
for (const [flag, vercelEnv, expected] of envCases) {
  check(`flag=${JSON.stringify(flag)} vercelEnv=${JSON.stringify(vercelEnv)} -> ${expected}`,
    isEnforcementDisabled({ flag, vercelEnv }) === expected);
}

// --- decideGate
console.log('\n=== decideGate');
const STATES: BillingState[] = ['FULL', 'GRACE', 'READ_ONLY', 'LOCKED'];
const READ = ['GET', 'HEAD', 'OPTIONS'];
const WRITE = ['POST', 'PATCH', 'PUT', 'DELETE'];
// Non-allowlisted paths, including near misses of the allowlisted ones.
const OPEN_PATHS = ['/api/events', '/api/members', '/api/members/me', '/api/members/me/acceptance', '/api/members/mee',
  '/api/billingx', '/api/billing', '/api/members/me/unavailability'];
for (const state of STATES) {
  for (const method of [...READ, ...WRITE]) {
    for (const pathname of OPEN_PATHS) {
      // The one allowlisted combination among these paths: none (DELETE /api/members/me is checked below).
      const isSelfDelete = method === 'DELETE' && pathname === '/api/members/me';
      const isAcceptPost = method === 'POST' && pathname === '/api/members/me/acceptance';
      let expected: GateDecision;
      if (state === 'FULL' || state === 'GRACE') expected = 'allow';
      else if (isSelfDelete || isAcceptPost) expected = 'allow';
      else if (state === 'READ_ONLY') expected = READ.includes(method) ? 'allow' : 'read-only';
      else expected = 'locked';
      const got = decideGate({ state, method, pathname });
      check(`${state} ${method} ${pathname} -> ${expected}`, got === expected, `got ${got}`);
    }
  }
}
console.log('  allowlisted routes (always allowed, in every state):');
const ALLOWED: Array<[string, string]> = [
  ['DELETE', '/api/members/me'],
  ['POST', '/api/members/me/acceptance'],
  ['post', '/api/members/me/acceptance'],
  ['POST', '/api/members/me/acceptance/'],
  ['delete', '/api/members/me'],
  ['DELETE', '/api/members/me/'],
  ['GET', '/api/billing/status'],
  ['POST', '/api/billing/status'],
  ['POST', '/api/billing/checkout'],
  ['PATCH', '/api/billing/anything/deeper'],
  ['DELETE', '/api/billing/x'],
];
for (const state of STATES) {
  for (const [method, pathname] of ALLOWED) {
    check(`${state} ${method} ${pathname} -> allow`, decideGate({ state, method, pathname }) === 'allow');
  }
}
console.log('  near misses stay blocked in LOCKED:');
for (const [method, pathname] of [
  ['PATCH', '/api/members/me'], ['GET', '/api/members/me'], ['POST', '/api/members/me'],
  ['DELETE', '/api/members'], ['DELETE', '/api/members/me/acceptance'], ['DELETE', '/api/members/mee'],
  ['PATCH', '/api/members/me/acceptance'], ['PUT', '/api/members/me/acceptance'], ['GET', '/api/members/me/acceptance'],
  ['POST', '/api/members/me/acceptance/x'], ['POST', '/api/members/me/acceptancex'],
  ['POST', '/api/events/abc/view'], ['POST', '/api/announcements/abc/acknowledge'],
  ['POST', '/api/members'], ['POST', '/api/events'],
  ['DELETE', '/api/members/me/x'], ['GET', '/api/billingx/status'], ['GET', '/api/billing'], ['GET', '/api/events'],
  ['DELETE', '/API/members/me'], ['DELETE', '/api/members/ME'],
]) {
  check(`LOCKED ${method} ${pathname} -> locked`, decideGate({ state: 'LOCKED', method, pathname }) === 'locked');
}
check('a custom allowlist is honored', decideGate({ state: 'LOCKED', method: 'GET', pathname: '/x', allowlist: [{ path: '/x' }] }) === 'allow');
check('an empty allowlist blocks even /api/billing/status in LOCKED',
  decideGate({ state: 'LOCKED', method: 'GET', pathname: '/api/billing/status', allowlist: [] }) === 'locked');
check('isGateAllowlisted matches decideGate for DELETE /api/members/me',
  isGateAllowlisted('DELETE', '/api/members/me') && !isGateAllowlisted('PATCH', '/api/members/me'));
check('isGateAllowlisted: POST acceptance yes; PATCH/DELETE acceptance no',
  isGateAllowlisted('POST', '/api/members/me/acceptance') && !isGateAllowlisted('PATCH', '/api/members/me/acceptance') &&
  !isGateAllowlisted('DELETE', '/api/members/me/acceptance'));
check('the default allowlist has exactly three entries', BILLING_GATE_ALLOWLIST.length === 3);

// --- messages: plain, no prices or plans
console.log('\n=== messages');
for (const [name, msg] of [['read-only', BILLING_READ_ONLY_MESSAGE], ['locked', BILLING_LOCKED_MESSAGE]] as const) {
  check(`${name} message has no price, plan, Stripe or dollar sign`, !/\$|price|plan|stripe|pay|trial|subscri|upgrade/i.test(msg), msg);
  check(`${name} message tells the person to ask their administrator`, /ask your administrator/i.test(msg));
}

console.log(failed === 0 ? `\nALL PASSED (${total} checks)` : `\n${failed} FAILED (of ${total})`);
process.exit(failed === 0 ? 0 : 1);
