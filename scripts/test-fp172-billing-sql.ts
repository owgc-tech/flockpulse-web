/**
 * FP-172 / FP-173: billing foundation, database side (migration 20261130000092).
 *
 * Runs against the LOCAL Supabase only (assertLocalDb) with the migration applied (`supabase db reset`).
 * Run: npx tsx scripts/test-fp172-billing-sql.ts
 *
 * Covers: the same fixtures through tenant_billing_state() and computeBillingState() (parity), new-tenant defaults,
 * set_tenant_billing_override() (valid, invalid, clear, idempotent second call writes no second audit row), the plans
 * seed, privileges (anon / authenticated / service_role), applying the migration file again, and (LAST, because it
 * drops and re-creates the billing columns on the LOCAL tenants table) the one-time backfill of existing tenants.
 * If that last part is ever interrupted, run `supabase db reset`.
 */

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRFA0NiK7kyqHQ4t6t0p0pWMj0F-PQsf2k3Ke6EzXLo';
process.env.SUPABASE_SERVICE_ROLE_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU';

// FP-263: refuse to run unless the database is on this computer.
import { assertLocalDb } from './lib/assert-local-db';
assertLocalDb();

import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import { createClient } from '@supabase/supabase-js';
import { computeBillingState, type BillingState, type TenantBillingRow } from '../src/features/billing/billing.state';

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
const SVC = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const svc = createClient(URL_, SVC);
const run = Date.now().toString(36);

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${detail ? ` -- ${detail}` : ''}`); }
}

const MIGRATION = readFileSync('supabase/migrations/20261130000092_billing_foundation.sql', 'utf8');
const DB_CONTAINER = 'supabase_db_flockpulse-web'; // the LOCAL Supabase database container
function psql(sql: string): string {
  return execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-At'],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}

async function mkTenant(label: string, cols: Record<string, unknown> = {}): Promise<string> {
  const { data, error } = await svc.from('tenants').insert({ name: `fp172 ${label} ${run}`, ...cols }).select('id').single();
  if (error) throw new Error(`tenant ${label}: ${error.message}`);
  return data.id as string;
}
async function sqlState(id: string, now: Date): Promise<string> {
  const { data, error } = await svc.rpc('tenant_billing_state', { p_tenant_id: id, p_now: now.toISOString() });
  if (error) throw new Error(`tenant_billing_state: ${error.message}`);
  return data as string;
}
async function overrideAudit(id: string) {
  const { data, error } = await svc.from('audit_logs').select('actor_id, before_value, after_value, entity_type, action')
    .eq('tenant_id', id).eq('entity_id', id).eq('action', 'billing_override_set').order('created_at', { ascending: true });
  if (error) throw new Error(error.message);
  return data ?? [];
}

const NOW = new Date('2026-12-01T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString();

async function main() {
  // ====================================================================== plans seed
  console.log('=== plans (FP-173 prices)');
  const { data: plans, error: pe } = await svc.from('plans').select('*').order('sort_order');
  if (pe) throw new Error(pe.message);
  const want = [
    ['starter', 'Starter', 75, 2500, 25000], ['community', 'Community', 200, 4900, 49000],
    ['growth', 'Growth', 500, 7900, 79000], ['network', 'Network', 1500, 12900, 129000],
  ] as const;
  check('exactly four plans, in order', plans!.length === 4 && plans!.every((p, i) => p.id === want[i][0] && p.sort_order === i + 1));
  for (const [id, name, limit, monthly, yearly] of want) {
    const p = plans!.find((x) => x.id === id);
    check(`${id}: ${name}, up to ${limit} members, ${monthly} / ${yearly} cents`,
      !!p && p.display_name === name && p.member_limit === limit && p.monthly_price_cents === monthly && p.yearly_price_cents === yearly);
    check(`${id}: yearly is 10 times monthly`, !!p && p.yearly_price_cents === p.monthly_price_cents * 10);
  }

  // ====================================================================== new-tenant defaults
  console.log('\n=== new tenant defaults');
  const tNew = await mkTenant('defaults');
  const { data: d, error: de } = await svc.from('tenants').select('*').eq('id', tNew).single();
  if (de) throw new Error(de.message);
  check('billing_status TRIALING', d.billing_status === 'TRIALING');
  check('no override, no end date, no plan, no Stripe ids, no period end, no past_due_since',
    d.billing_override === null && d.billing_override_until === null && d.plan_id === null && d.billing_interval === null &&
    d.stripe_customer_id === null && d.stripe_subscription_id === null && d.current_period_end === null && d.past_due_since === null);
  const trialDays = (new Date(d.trial_ends_at).getTime() - new Date(d.created_at).getTime()) / DAY;
  check(`trial is 30 days from creation (got ${trialDays.toFixed(4)})`, Math.abs(trialDays - 30) < 0.01);
  const { data: st0 } = await svc.rpc('tenant_billing_state', { p_tenant_id: tNew });
  check('state with the default p_now: FULL (inside the trial)', st0 === 'FULL');

  // ====================================================================== parity
  console.log('\n=== parity: tenant_billing_state() vs computeBillingState(), same fixtures');
  type Fx = [string, Partial<Record<string, unknown>>, BillingState];
  const fixtures: Fx[] = [
    ['ACTIVE', { billing_status: 'ACTIVE' }, 'FULL'],
    ['ACTIVE, trial long over', { billing_status: 'ACTIVE', trial_ends_at: at(-30 * DAY) }, 'FULL'],
    ['TRIALING, ends tomorrow', { billing_status: 'TRIALING', trial_ends_at: at(+DAY) }, 'FULL'],
    ['TRIALING, ends in 1 ms', { billing_status: 'TRIALING', trial_ends_at: at(+1) }, 'FULL'],
    ['TRIALING, ends exactly now', { billing_status: 'TRIALING', trial_ends_at: at(0) }, 'READ_ONLY'],
    ['TRIALING, ended 1 ms ago', { billing_status: 'TRIALING', trial_ends_at: at(-1) }, 'READ_ONLY'],
    ['TRIALING, ended 40 days ago', { billing_status: 'TRIALING', trial_ends_at: at(-40 * DAY) }, 'READ_ONLY'],
    ['PAST_DUE, past_due_since NULL', { billing_status: 'PAST_DUE', past_due_since: null }, 'GRACE'],
    ['PAST_DUE, since now', { billing_status: 'PAST_DUE', past_due_since: at(0) }, 'GRACE'],
    ['PAST_DUE, since 13 days ago', { billing_status: 'PAST_DUE', past_due_since: at(-13 * DAY) }, 'GRACE'],
    ['PAST_DUE, since 14 days minus 1 ms', { billing_status: 'PAST_DUE', past_due_since: at(-14 * DAY + 1) }, 'GRACE'],
    ['PAST_DUE, since exactly 14 days ago', { billing_status: 'PAST_DUE', past_due_since: at(-14 * DAY) }, 'READ_ONLY'],
    ['PAST_DUE, since 14 days plus 1 ms', { billing_status: 'PAST_DUE', past_due_since: at(-14 * DAY - 1) }, 'READ_ONLY'],
    ['PAST_DUE, since 15 days ago', { billing_status: 'PAST_DUE', past_due_since: at(-15 * DAY) }, 'READ_ONLY'],
    ['CANCELED', { billing_status: 'CANCELED' }, 'LOCKED'],
    ['override FULL, no end, CANCELED', { billing_status: 'CANCELED', billing_override: 'FULL' }, 'FULL'],
    ['override FULL, no end, trial over', { trial_ends_at: at(-90 * DAY), billing_override: 'FULL' }, 'FULL'],
    ['override GRACE, no end, CANCELED', { billing_status: 'CANCELED', billing_override: 'GRACE' }, 'GRACE'],
    ['override READ_ONLY, no end, ACTIVE', { billing_status: 'ACTIVE', billing_override: 'READ_ONLY' }, 'READ_ONLY'],
    ['override LOCKED, no end, ACTIVE', { billing_status: 'ACTIVE', billing_override: 'LOCKED' }, 'LOCKED'],
    ['override FULL ending tomorrow, CANCELED', { billing_status: 'CANCELED', billing_override: 'FULL', billing_override_until: at(+DAY) }, 'FULL'],
    ['override FULL ending in 1 ms, CANCELED', { billing_status: 'CANCELED', billing_override: 'FULL', billing_override_until: at(+1) }, 'FULL'],
    ['override FULL ending exactly now, CANCELED', { billing_status: 'CANCELED', billing_override: 'FULL', billing_override_until: at(0) }, 'LOCKED'],
    ['override FULL ended 1 ms ago, trial running', { billing_override: 'FULL', billing_override_until: at(-1), trial_ends_at: at(+DAY) }, 'FULL'],
    ['override FULL ended yesterday, trial over', { billing_override: 'FULL', billing_override_until: at(-DAY), trial_ends_at: at(-DAY) }, 'READ_ONLY'],
    ['override LOCKED ended yesterday, ACTIVE', { billing_status: 'ACTIVE', billing_override: 'LOCKED', billing_override_until: at(-DAY) }, 'FULL'],
    ['override unset, ACTIVE', { billing_status: 'ACTIVE', billing_override: null }, 'FULL'],
  ];
  for (const [name, cols, expected] of fixtures) {
    const id = await mkTenant(name, cols);
    const { data: r, error: re } = await svc.from('tenants')
      .select('billing_status, trial_ends_at, past_due_since, billing_override, billing_override_until').eq('id', id).single();
    if (re) throw new Error(re.message);
    const sql = await sqlState(id, NOW);
    const ts = computeBillingState(r as TenantBillingRow, NOW);
    check(`${name}: SQL ${sql}, TypeScript ${ts}, expected ${expected}`, sql === expected && ts === expected && sql === ts);
  }
  check('unknown tenant: SQL LOCKED, TypeScript (null row) LOCKED',
    (await sqlState('00000000-0000-4000-8000-000000172172', NOW)) === 'LOCKED' && computeBillingState(null, NOW) === 'LOCKED');
  const { error: badStatus } = await svc.from('tenants').insert({ name: `fp172 bad ${run}`, billing_status: 'WEIRD' });
  check('an unknown billing_status is refused by the table', !!badStatus && badStatus.code === '23514', badStatus?.code);
  const { error: badOv } = await svc.from('tenants').insert({ name: `fp172 bad ${run}`, billing_override: 'BOGUS' });
  check('an unknown billing_override is refused by the table', !!badOv && badOv.code === '23514', badOv?.code);
  const { error: untilOnly } = await svc.from('tenants').insert({ name: `fp172 bad ${run}`, billing_override_until: at(+DAY) });
  check('an end date without an override is refused by the table', !!untilOnly && untilOnly.code === '23514', untilOnly?.code);
  const tPlan = await mkTenant('plan fk');
  const { error: badPlan } = await svc.from('tenants').update({ plan_id: 'does_not_exist' }).eq('id', tPlan);
  check('plan_id must exist in plans', !!badPlan && badPlan.code === '23503', badPlan?.code);
  const { error: goodPlan } = await svc.from('tenants').update({ plan_id: 'starter', billing_interval: 'MONTH' }).eq('id', tPlan);
  check('plan_id starter / MONTH accepted', !goodPlan);

  // Stripe ids are unique when set.
  const tS1 = await mkTenant('stripe 1');
  const tS2 = await mkTenant('stripe 2');
  const cus = `cus_test_${run}`;
  const r1 = await svc.from('tenants').update({ stripe_customer_id: cus, stripe_subscription_id: `sub_test_${run}` }).eq('id', tS1);
  const r2 = await svc.from('tenants').update({ stripe_customer_id: cus }).eq('id', tS2);
  const r3 = await svc.from('tenants').update({ stripe_subscription_id: `sub_test_${run}` }).eq('id', tS2);
  check('the same Stripe customer id cannot be on two tenants', !r1.error && !!r2.error && r2.error.code === '23505', r2.error?.code);
  check('the same Stripe subscription id cannot be on two tenants', !!r3.error && r3.error.code === '23505', r3.error?.code);
  const tS3 = await mkTenant('stripe nulls 1');
  const tS4 = await mkTenant('stripe nulls 2');
  check('two tenants with no Stripe ids coexist', !!tS3 && !!tS4);

  // ====================================================================== override function
  console.log('\n=== set_tenant_billing_override()');
  const tO = await mkTenant('override', { billing_status: 'ACTIVE' });
  const setOv = (state: string | null, until: string | null = null) =>
    svc.rpc('set_tenant_billing_override', { p_tenant_id: tO, p_state: state, p_until: until });
  const ovRow = async () => (await svc.from('tenants').select('billing_override, billing_override_until').eq('id', tO).single()).data!;

  check('starts with no audit row for this tenant', (await overrideAudit(tO)).length === 0);
  let r = await setOv('READ_ONLY');
  check('set READ_ONLY: no error', !r.error, r.error?.message);
  check('state is now READ_ONLY', (await sqlState(tO, new Date())) === 'READ_ONLY');
  check('exactly one audit row', (await overrideAudit(tO)).length === 1);
  const a1 = (await overrideAudit(tO))[0];
  check('audit row: entity tenant, action billing_override_set, actor_id NULL (operator)',
    a1.entity_type === 'tenant' && a1.action === 'billing_override_set' && a1.actor_id === null);
  check('audit row keeps billing_override and billing_override_until (before NULL/NULL, after READ_ONLY/NULL)',
    JSON.stringify(a1.before_value) === JSON.stringify({ billing_override: null, billing_override_until: null }) &&
    JSON.stringify(a1.after_value) === JSON.stringify({ billing_override: 'READ_ONLY', billing_override_until: null }), JSON.stringify(a1));
  check('audit row holds only the two keys (ids and states, no names or text)',
    Object.keys(a1.after_value as object).sort().join() === 'billing_override,billing_override_until');

  r = await setOv('READ_ONLY');
  check('the identical call again: no error', !r.error, r.error?.message);
  check('the identical call again writes NO second audit row (idempotent)', (await overrideAudit(tO)).length === 1);

  const until = at(+7 * DAY);
  r = await setOv('FULL', until);
  check('set FULL with an end date: no error', !r.error, r.error?.message);
  check('stored end date is the one given', new Date((await ovRow()).billing_override_until!).getTime() === new Date(until).getTime());
  check('now a second audit row (state and date changed)', (await overrideAudit(tO)).length === 2);
  check('state FULL before the end date, back to ACTIVE-derived FULL after it either way',
    (await sqlState(tO, new Date())) === 'FULL');
  r = await setOv('LOCKED', at(-DAY));
  check('an end date in the past is accepted (an already-ended override)', !r.error, r.error?.message);
  check('an ended override does not apply: ACTIVE decides, FULL', (await sqlState(tO, new Date())) === 'FULL');

  r = await setOv('BOGUS');
  check('invalid state refused', !!r.error && /invalid billing override state/.test(r.error.message), r.error?.message);
  r = await setOv(null, at(+DAY));
  check('an end date without a state refused', !!r.error && /needs a state/.test(r.error.message), r.error?.message);
  r = await svc.rpc('set_tenant_billing_override', { p_tenant_id: '00000000-0000-4000-8000-000000172172', p_state: 'FULL', p_until: null });
  check('unknown tenant refused', !!r.error && /tenant not found/.test(r.error.message), r.error?.message);
  check('refused calls changed nothing and wrote no audit row', (await overrideAudit(tO)).length === 3);

  const beforeClear = (await overrideAudit(tO)).length;
  r = await setOv(null, null);
  check('clear (NULL, NULL): no error', !r.error, r.error?.message);
  const cleared = await ovRow();
  check('cleared: override NULL and end date NULL', cleared.billing_override === null && cleared.billing_override_until === null);
  check('clearing wrote one audit row', (await overrideAudit(tO)).length === beforeClear + 1);
  r = await setOv(null, null);
  check('clearing again writes no second audit row (idempotent)', !r.error && (await overrideAudit(tO)).length === beforeClear + 1);
  r = await setOv('GRACE', null);
  check('every valid state accepted: GRACE', !r.error && (await sqlState(tO, new Date())) === 'GRACE');
  r = await setOv('LOCKED', null);
  check('every valid state accepted: LOCKED', !r.error && (await sqlState(tO, new Date())) === 'LOCKED');
  await setOv(null, null);

  // ====================================================================== privileges
  console.log('\n=== privileges (API-only access, FP-228)');
  const anon = createClient(URL_, ANON);
  const email = `fp172-${run}@test.local`;
  const created = await svc.auth.admin.createUser({ email, password: 'Test-password-172!', email_confirm: true });
  if (created.error) throw new Error(created.error.message);
  const { data: sess, error: se } = await anon.auth.signInWithPassword({ email, password: 'Test-password-172!' });
  if (se || !sess.session) throw new Error(`sign in: ${se?.message}`);
  const authed = createClient(URL_, ANON, { global: { headers: { Authorization: `Bearer ${sess.session.access_token}` } } });
  const who: Array<[string, ReturnType<typeof createClient>]> = [['anon', anon], ['authenticated', authed]];
  for (const [label, c] of who) {
    const s = await c.rpc('tenant_billing_state', { p_tenant_id: tO });
    check(`${label} cannot call tenant_billing_state()`, !!s.error && s.error.code === '42501', s.error?.code);
    const o = await c.rpc('set_tenant_billing_override', { p_tenant_id: tO, p_state: 'LOCKED', p_until: null });
    check(`${label} cannot call set_tenant_billing_override()`, !!o.error && o.error.code === '42501', o.error?.code);
    const pl = await c.from('plans').select('id');
    check(`${label} cannot read plans`, !!pl.error && pl.error.code === '42501', pl.error?.code);
    const tc = await c.from('tenants').select('billing_override, billing_status, stripe_customer_id').eq('id', tO);
    check(`${label} cannot read the billing columns of tenants`, !!tc.error && tc.error.code === '42501', tc.error?.code);
    const wr = await c.from('tenants').update({ billing_override: 'FULL' }).eq('id', tO);
    check(`${label} cannot write billing_override`, !!wr.error && wr.error.code === '42501', wr.error?.code);
  }
  check('the override really is still unset after those attempts', (await ovRow()).billing_override === null);
  check('service_role can read plans and call both functions',
    !(await svc.from('plans').select('id')).error && (await sqlState(tO, new Date())) === 'FULL');
  const colPriv = psql(`select
      has_column_privilege('authenticated','public.tenants','billing_override','SELECT'),
      has_column_privilege('anon','public.tenants','billing_status','SELECT'),
      has_column_privilege('authenticated','public.tenants','stripe_customer_id','UPDATE'),
      has_column_privilege('service_role','public.tenants','billing_override','UPDATE'),
      has_table_privilege('authenticated','public.plans','SELECT'),
      has_table_privilege('anon','public.plans','SELECT'),
      has_table_privilege('service_role','public.plans','SELECT,INSERT,UPDATE,DELETE'),
      has_function_privilege('authenticated','public.tenant_billing_state(uuid,timestamptz)','EXECUTE'),
      has_function_privilege('anon','public.set_tenant_billing_override(uuid,text,timestamptz)','EXECUTE'),
      has_function_privilege('service_role','public.set_tenant_billing_override(uuid,text,timestamptz)','EXECUTE');`);
  check(`catalog privileges: only service_role has any (got ${colPriv})`, colPriv === 'f|f|f|t|f|f|t|f|f|t');
  check('plans has row level security enabled', psql(`select relrowsecurity from pg_class where oid = 'public.plans'::regclass;`) === 't');

  // ====================================================================== applying the migration file again
  console.log('\n=== applying the migration file again');
  const snap = () => psql(`select md5(string_agg(t::text, '|' order by id)) from public.tenants t;`)
    + '/' + psql(`select count(*) from public.audit_logs where action = 'billing_override_set';`)
    + '/' + psql(`select md5(string_agg(p::text, '|' order by id)) from public.plans p;`);
  const s0 = snap();
  let again = 'ok';
  try { for (let i = 0; i < 2; i++) psql(MIGRATION); } catch (e) { again = 'ERROR ' + ((e as { stderr?: string }).stderr ?? (e as Error).message).slice(0, 300); }
  check('applying it twice more is clean', again === 'ok', again);
  check('and changes no tenant row, writes no audit row, changes no plan', snap() === s0);

  // ====================================================================== one-time backfill (LAST: destructive on the local tenants table)
  console.log('\n=== one-time backfill of existing tenants (drops and re-creates the billing columns, LOCAL database only)');
  const colsBefore = psql(`select string_agg(column_name||':'||data_type||':'||is_nullable||':'||coalesce(column_default,''), ';' order by column_name)
    from information_schema.columns where table_schema='public' and table_name='tenants';`);
  psql(`
    DROP FUNCTION public.tenant_billing_state(UUID, TIMESTAMPTZ);
    DROP FUNCTION public.set_tenant_billing_override(UUID, TEXT, TIMESTAMPTZ);
    ALTER TABLE public.tenants
      DROP COLUMN billing_status, DROP COLUMN trial_ends_at, DROP COLUMN plan_id, DROP COLUMN billing_interval,
      DROP COLUMN current_period_end, DROP COLUMN past_due_since, DROP COLUMN stripe_customer_id,
      DROP COLUMN stripe_subscription_id, DROP COLUMN billing_override, DROP COLUMN billing_override_until;
    DROP TABLE public.plans;`);
  check('the billing columns and plans are gone (simulating the state before the migration)',
    psql(`select count(*) from information_schema.columns where table_schema='public' and table_name='tenants' and column_name like 'billing%';`) === '0');
  const [bfA, bfB] = psql(`insert into public.tenants (name) values ('fp172 backfill A ${run}'), ('fp172 backfill B ${run}') returning id;`).split(/\s+/);
  const nTenants = Number(psql(`select count(*) from public.tenants;`));
  const auditBefore = Number(psql(`select count(*) from public.audit_logs where action = 'billing_override_set';`));
  psql(MIGRATION);
  check(`first run: every one of the ${nTenants} existing tenants is override FULL with no end date`,
    psql(`select count(*) from public.tenants where billing_override = 'FULL' and billing_override_until is null;`) === String(nTenants));
  check('first run: every tenant is state FULL', psql(`select count(*) from public.tenants where public.tenant_billing_state(id) = 'FULL';`) === String(nTenants));
  check(`first run: exactly one audit row per tenant (${nTenants} new)`,
    Number(psql(`select count(*) from public.audit_logs where action = 'billing_override_set';`)) === auditBefore + nTenants);
  check('first run: the two stand-in tenants each have one audit row, actor NULL, before NULL/NULL, after FULL/NULL',
    psql(`select count(*) from public.audit_logs where action='billing_override_set' and entity_id in ('${bfA}','${bfB}')
          and actor_id is null and after_value = '{"billing_override": "FULL", "billing_override_until": null}'::jsonb
          and before_value = '{"billing_override": null, "billing_override_until": null}'::jsonb;`) === '2');
  check('first run: plans re-seeded (4 rows)', psql(`select count(*) from public.plans;`) === '4');
  const auditAfter1 = Number(psql(`select count(*) from public.audit_logs where action = 'billing_override_set';`));
  const tenantsAfter1 = psql(`select md5(string_agg(t::text, '|' order by id)) from public.tenants t;`);
  psql(MIGRATION);
  check('second run: no second backfill audit row', Number(psql(`select count(*) from public.audit_logs where action = 'billing_override_set';`)) === auditAfter1);
  check('second run: no tenant row changed', psql(`select md5(string_agg(t::text, '|' order by id)) from public.tenants t;`) === tenantsAfter1);
  const colsAfter = psql(`select string_agg(column_name||':'||data_type||':'||is_nullable||':'||coalesce(column_default,''), ';' order by column_name)
    from information_schema.columns where table_schema='public' and table_name='tenants';`);
  check('the tenants columns (names, types, nullability, defaults) are exactly as before the drop', colsAfter === colsBefore);
  const { data: viaApi } = await svc.rpc('tenant_billing_state', { p_tenant_id: bfA });
  check('the re-created function answers through the API (service role): FULL', viaApi === 'FULL');
  const noGrants = psql(`select has_function_privilege('authenticated','public.tenant_billing_state(uuid,timestamptz)','EXECUTE'),
    has_table_privilege('anon','public.plans','SELECT'), has_table_privilege('service_role','public.plans','SELECT');`);
  check(`privileges are the same after the re-creation (got ${noGrants})`, noGrants === 'f|f|t');
}

main()
  .then(() => {
    console.log(failed === 0 ? `\nALL PASSED (${passed} checks)` : `\n${failed} FAILED (of ${passed + failed})`);
    process.exit(failed === 0 ? 0 : 1);
  })
  .catch((e) => {
    console.error('\nERROR', e);
    console.error('If this stopped during the backfill part, run `supabase db reset` before anything else.');
    process.exit(1);
  });
