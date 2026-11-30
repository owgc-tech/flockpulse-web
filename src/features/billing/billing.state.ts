// FP-172 / FP-173: pure billing rules. No Next.js, no database, no environment reads, so they can be
// tested directly (scripts/test-billing-state.ts) and are the TypeScript twin of the SQL function
// public.tenant_billing_state() in supabase/migrations/20261130000092_billing_foundation.sql.
// Keep the two in step: scripts/test-fp172-billing-sql.ts runs the same fixtures through both.

export type BillingState = 'FULL' | 'GRACE' | 'READ_ONLY' | 'LOCKED';
export type BillingStatus = 'TRIALING' | 'ACTIVE' | 'PAST_DUE' | 'CANCELED';

// The columns of `tenants` the access state depends on. Timestamps are ISO strings, as PostgREST returns them.
export interface TenantBillingRow {
  billing_status: BillingStatus;
  trial_ends_at: string | null;
  past_due_since: string | null;
  billing_override: BillingState | null;
  billing_override_until: string | null;
}

export const BILLING_COLUMNS = 'billing_status, trial_ends_at, past_due_since, billing_override, billing_override_until';

// Failed payment: full access for this long, then read-only (FP-172).
export const GRACE_DAYS = 14;
const GRACE_MS = GRACE_DAYS * 24 * 60 * 60 * 1000;

const OVERRIDE_STATES: readonly string[] = ['FULL', 'GRACE', 'READ_ONLY', 'LOCKED'];

function ms(value: string | null): number | null {
  if (value === null) return null;
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? null : t;
}

// Same rules, in the same order, as tenant_billing_state(). A missing tenant (null) is LOCKED, as in SQL.
// Every comparison is strict, so "exactly at" a boundary is already on the far side of it.
export function computeBillingState(row: TenantBillingRow | null, now: Date): BillingState {
  if (!row) return 'LOCKED';
  const nowMs = now.getTime();

  const until = ms(row.billing_override_until);
  if (row.billing_override !== null && OVERRIDE_STATES.includes(row.billing_override)
      && (row.billing_override_until === null || (until !== null && until > nowMs))) {
    return row.billing_override;
  }

  if (row.billing_status === 'ACTIVE') return 'FULL';
  if (row.billing_status === 'TRIALING') {
    const trialEnd = ms(row.trial_ends_at);
    return trialEnd !== null && trialEnd > nowMs ? 'FULL' : 'READ_ONLY';
  }
  if (row.billing_status === 'PAST_DUE') {
    const since = ms(row.past_due_since);
    return row.past_due_since === null || (since !== null && since + GRACE_MS > nowMs) ? 'GRACE' : 'READ_ONLY';
  }
  return 'LOCKED'; // CANCELED (and anything unknown)
}

// Enforcement can be switched off with BILLING_ENFORCEMENT=off, but never in production.
export function isEnforcementDisabled(input: { flag: string | undefined; vercelEnv: string | undefined }): boolean {
  return input.flag === 'off' && input.vercelEnv !== 'production';
}

export type GateDecision = 'allow' | 'read-only' | 'locked';

// One allowlisted route. `methods` omitted means every method; `includeSubpaths` also matches path + '/...'.
export interface GateAllowEntry {
  path: string;
  methods?: readonly string[];
  includeSubpaths?: boolean;
}

// Always allowed, in every state: a member deleting their own account (invariant 5, FP-235/237; that route is
// DELETE /api/members/me, and only DELETE: the profile PATCH is NOT on the list), accepting the required
// Terms/Privacy screen (FP-254: POST /api/members/me/acceptance, POST only, so a member of a READ_ONLY
// community can still get past it), and the billing routes. The /view and /acknowledge POSTs stay blocked.
export const BILLING_GATE_ALLOWLIST: readonly GateAllowEntry[] = [
  { path: '/api/members/me', methods: ['DELETE'] },
  { path: '/api/members/me/acceptance', methods: ['POST'] },
  { path: '/api/billing', includeSubpaths: true },
];

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function normalizePath(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
}

export function isGateAllowlisted(
  method: string,
  pathname: string,
  allowlist: readonly GateAllowEntry[] = BILLING_GATE_ALLOWLIST
): boolean {
  const m = method.toUpperCase();
  const p = normalizePath(pathname);
  return allowlist.some((e) => {
    const pathOk = e.includeSubpaths ? p.startsWith(e.path + '/') : p === e.path;
    return pathOk && (e.methods === undefined || e.methods.includes(m));
  });
}

export function decideGate(input: {
  state: BillingState;
  method: string;
  pathname: string;
  allowlist?: readonly GateAllowEntry[];
}): GateDecision {
  if (input.state === 'FULL' || input.state === 'GRACE') return 'allow';
  if (isGateAllowlisted(input.method, input.pathname, input.allowlist ?? BILLING_GATE_ALLOWLIST)) return 'allow';
  if (input.state === 'READ_ONLY') return READ_METHODS.has(input.method.toUpperCase()) ? 'allow' : 'read-only';
  return 'locked';
}

export const BILLING_READ_ONLY_MESSAGE = 'This community is read-only right now. Please ask your administrator.';
export const BILLING_LOCKED_MESSAGE = 'This community is not active right now. Please ask your administrator.';
