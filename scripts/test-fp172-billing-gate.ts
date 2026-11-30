/**
 * FP-172 / FP-173: the billing gate inside withAuth(), and GET /api/billing/status (real route handler).
 *
 * Real Auth JWTs, real withAuth, the real status route, against the LOCAL database (supabase start + db reset,
 * migration 20261130000092 applied). Handlers other than the status route are stubs that only record "reached".
 * Run: npx tsx scripts/test-fp172-billing-gate.ts
 *
 * The fail-open check temporarily renames one tenants column in the LOCAL database and renames it back in a
 * `finally`. If this is ever killed mid-run, run `supabase db reset`.
 */

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRFA0NiK7kyqHQ4t6t0p0pWMj0F-PQsf2k3Ke6EzXLo';
process.env.SUPABASE_SERVICE_ROLE_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU';
delete process.env.BILLING_ENFORCEMENT;
delete process.env.VERCEL_ENV;

// FP-263: refuse to run unless the database is on this computer.
import { assertLocalDb } from './lib/assert-local-db';
assertLocalDb();

import { execFileSync } from 'child_process';
import { createClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import { withAuth, type Role } from '../src/lib/auth/middleware';
import { BILLING_LOCKED_MESSAGE, BILLING_READ_ONLY_MESSAGE } from '../src/features/billing/billing.state';
import { GET as statusGET } from '../app/api/billing/status/route';

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const svc = createClient(URL_, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const anon = createClient(URL_, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
const run = Date.now().toString(36);
const DAY = 24 * 60 * 60 * 1000;

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${detail ? ` -- ${detail}` : ''}`); }
}
function psql(sql: string): string {
  return execFileSync('docker', ['exec', '-i', 'supabase_db_flockpulse-web', 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-At'],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}

// Count the HTTP calls each request makes (auth, members, tenants), to report the query count per request.
const calls: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const u = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
  const p = new URL(u).pathname;
  calls.push(p.startsWith('/rest/v1/') ? `rest:${p.slice(9)}` : p.startsWith('/auth/v1/') ? `auth:${p.slice(9)}` : p);
  return realFetch(input, init);
}) as typeof fetch;

type Person = { token: string; role: Role; tenant: string };
async function mkTenant(label: string): Promise<string> {
  const { data, error } = await svc.from('tenants').insert({ name: `fp172 gate ${label} ${run}` }).select('id').single();
  if (error) throw new Error(error.message);
  return data.id as string;
}
async function mkPerson(tenant: string, first: string, role: Role): Promise<Person> {
  const email = `fp172-${first.toLowerCase()}-${run}@test.local`;
  const created = await svc.auth.admin.createUser({ email, password: 'Pw-12345-abcde', email_confirm: true, app_metadata: { tenant_id: tenant, role } });
  if (created.error) throw created.error;
  const m = await svc.from('members').insert({
    tenant_id: tenant, user_id: created.data.user!.id, email, role, first_name: first, last_name: 'Gate',
    gender: 'FEMALE', marital_status: 'SINGLE',
  }).select('id').single();
  if (m.error) throw m.error;
  await svc.auth.admin.updateUserById(created.data.user!.id, { app_metadata: { tenant_id: tenant, role, member_id: m.data.id } });
  const { data: sess, error } = await anon.auth.signInWithPassword({ email, password: 'Pw-12345-abcde' });
  if (error || !sess.session) throw error ?? new Error('no session');
  return { token: sess.session.access_token, role, tenant };
}

let reached = 0;
const stub = async () => { reached++; return NextResponse.json({ data: { reached: true } }); };

interface Result { status: number; body: any; reached: boolean; calls: string[] }
async function call(method: string, path: string, token: string | null, handler: 'stub' | 'status' = 'stub'): Promise<Result> {
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  const req = new NextRequest(`http://localhost:3000${path}`, { method, headers, ...(method === 'GET' || method === 'HEAD' ? {} : { body: '{}' }) });
  const before = reached;
  calls.length = 0;
  const res = handler === 'status' ? await statusGET(req) : await withAuth(req, stub);
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: res.status, body, reached: reached > before, calls: [...calls] };
}

const setOverride = async (tenant: string, state: string | null, until: string | null = null) => {
  const { error } = await svc.rpc('set_tenant_billing_override', { p_tenant_id: tenant, p_state: state, p_until: until });
  if (error) throw new Error(error.message);
};
const setCols = async (tenant: string, cols: Record<string, unknown>) => {
  const { error } = await svc.from('tenants').update(cols).eq('id', tenant);
  if (error) throw new Error(error.message);
};
const blockedBody = (r: Result, code: string, msg: string) =>
  r.status === 403 && !r.reached && r.body?.error?.code === code && r.body?.error?.message === msg &&
  Object.keys(r.body).join() === 'error' && Object.keys(r.body.error).sort().join() === 'code,message';

async function main() {
  const tenant = await mkTenant('A');
  const other = await mkTenant('B');
  const admin = await mkPerson(tenant, 'Admin', 'ADMIN');
  const member = await mkPerson(tenant, 'Member', 'MEMBER');
  const otherAdmin = await mkPerson(other, 'OtherAdmin', 'ADMIN');
  const WRITES = ['POST', 'PATCH', 'PUT', 'DELETE'];

  console.log('=== FULL (a new tenant, inside its 30-day trial)');
  for (const p of [admin, member]) {
    for (const m of ['GET', ...WRITES]) {
      const r = await call(m, '/api/events', p.token);
      check(`${p.role} ${m} /api/events reaches the handler`, r.status === 200 && r.reached);
    }
  }

  console.log('\n=== query count per request');
  const rf = await call('PATCH', '/api/events', admin.token);
  check(`FULL, normal route: ${rf.calls.join(', ')} (auth + members + tenants = 3 calls)`,
    rf.calls.length === 3 && rf.calls.filter((c) => c === 'rest:tenants').length === 1 && rf.calls.filter((c) => c === 'rest:members').length === 1);
  const ra = await call('GET', '/api/billing/status', admin.token, 'status');
  check(`status route: ${ra.calls.join(', ')} (auth + members + tenants = 3 calls; the gate skips its own read for allowlisted routes)`,
    ra.calls.length === 3 && ra.calls.filter((c) => c === 'rest:tenants').length === 1);
  const rd = await call('DELETE', '/api/members/me', admin.token);
  check(`allowlisted DELETE /api/members/me: ${rd.calls.join(', ')} (no billing read: 2 calls)`, rd.reached && rd.calls.length === 2 && !rd.calls.includes('rest:tenants'));

  console.log('\n=== READ_ONLY (override)');
  await setOverride(tenant, 'READ_ONLY');
  for (const p of [admin, member]) {
    for (const m of ['GET', 'HEAD']) {
      const r = await call(m, '/api/events', p.token);
      check(`${p.role} ${m} /api/events still works`, r.status === 200 && r.reached);
    }
    for (const m of WRITES) {
      const r = await call(m, '/api/events', p.token);
      check(`${p.role} ${m} /api/events -> 403 BILLING_READ_ONLY, handler not reached, standard envelope`,
        blockedBody(r, 'BILLING_READ_ONLY', BILLING_READ_ONLY_MESSAGE), JSON.stringify(r));
    }
  }
  let r = await call('PATCH', '/api/members/me', member.token);
  check('PATCH /api/members/me (profile edit) is blocked too', blockedBody(r, 'BILLING_READ_ONLY', BILLING_READ_ONLY_MESSAGE));
  r = await call('DELETE', '/api/members/me', member.token);
  check('DELETE /api/members/me (delete my own account) is allowed (invariant 5)', r.status === 200 && r.reached);
  r = await call('DELETE', '/api/members', admin.token);
  check('DELETE /api/members (remove someone else) is blocked', blockedBody(r, 'BILLING_READ_ONLY', BILLING_READ_ONLY_MESSAGE));
  r = await call('POST', '/api/members/me/acceptance', member.token);
  check('POST /api/members/me/acceptance (accept Terms/Privacy, FP-254) is allowed in READ_ONLY', r.status === 200 && r.reached);
  r = await call('POST', '/api/members/me/acceptance', admin.token);
  check('POST /api/members/me/acceptance is allowed for an Admin in READ_ONLY', r.status === 200 && r.reached);
  for (const m of ['PATCH', 'DELETE', 'PUT']) {
    r = await call(m, '/api/members/me/acceptance', member.token);
    check(`${m} /api/members/me/acceptance follows the normal rule: blocked in READ_ONLY`, blockedBody(r, 'BILLING_READ_ONLY', BILLING_READ_ONLY_MESSAGE));
  }
  r = await call('GET', '/api/members/me/acceptance', member.token);
  check('GET /api/members/me/acceptance follows the normal rule: allowed in READ_ONLY', r.status === 200 && r.reached);
  for (const p of ['/api/events/abc/view', '/api/announcements/abc/acknowledge', '/api/events', '/api/members']) {
    r = await call('POST', p, member.token);
    check(`POST ${p} is still blocked in READ_ONLY`, blockedBody(r, 'BILLING_READ_ONLY', BILLING_READ_ONLY_MESSAGE));
  }
  r = await call('GET', '/api/billing/status', member.token, 'status');
  check('GET /api/billing/status answers { data: { state: "READ_ONLY" } } for a Member', r.status === 200 && JSON.stringify(r.body) === '{"data":{"state":"READ_ONLY"}}', JSON.stringify(r.body));
  r = await call('POST', '/api/billing/checkout', admin.token);
  check('POST /api/billing/<anything> (future Owner routes) is allowed', r.status === 200 && r.reached);
  r = await call('GET', '/api/events', otherAdmin.token);
  const rOther = await call('PATCH', '/api/events', otherAdmin.token);
  check('another tenant is not affected (GET and PATCH reach the handler)', r.reached && rOther.reached);

  console.log('\n=== LOCKED (override)');
  await setOverride(tenant, 'LOCKED');
  for (const p of [admin, member]) {
    for (const m of ['GET', 'HEAD', ...WRITES]) {
      const r2 = await call(m, '/api/events', p.token);
      check(`${p.role} ${m} /api/events -> 403 BILLING_LOCKED`, blockedBody(r2, 'BILLING_LOCKED', BILLING_LOCKED_MESSAGE), JSON.stringify(r2));
    }
  }
  r = await call('GET', '/api/members/me', member.token);
  check('GET /api/members/me is blocked in LOCKED', blockedBody(r, 'BILLING_LOCKED', BILLING_LOCKED_MESSAGE));
  r = await call('PATCH', '/api/members/me', member.token);
  check('PATCH /api/members/me is blocked in LOCKED', blockedBody(r, 'BILLING_LOCKED', BILLING_LOCKED_MESSAGE));
  r = await call('DELETE', '/api/members/me', member.token);
  check('DELETE /api/members/me (delete my own account) is still allowed in LOCKED (invariant 5)', r.status === 200 && r.reached);
  r = await call('DELETE', '/api/members/me/acceptance', member.token);
  check('DELETE /api/members/me/acceptance (a different method) is blocked in LOCKED', blockedBody(r, 'BILLING_LOCKED', BILLING_LOCKED_MESSAGE));
  r = await call('POST', '/api/members/me/acceptance', member.token);
  check('POST /api/members/me/acceptance (accept Terms/Privacy, FP-254) is allowed in LOCKED', r.status === 200 && r.reached);
  for (const m of ['GET', 'PATCH', 'PUT']) {
    r = await call(m, '/api/members/me/acceptance', member.token);
    check(`${m} /api/members/me/acceptance follows the normal rule: blocked in LOCKED`, blockedBody(r, 'BILLING_LOCKED', BILLING_LOCKED_MESSAGE));
  }
  for (const p of ['/api/events/abc/view', '/api/announcements/abc/acknowledge', '/api/events', '/api/members']) {
    r = await call('POST', p, member.token);
    check(`POST ${p} is still blocked in LOCKED`, blockedBody(r, 'BILLING_LOCKED', BILLING_LOCKED_MESSAGE));
  }
  r = await call('GET', '/api/billing/status', member.token, 'status');
  check('GET /api/billing/status answers LOCKED in LOCKED', r.status === 200 && r.body?.data?.state === 'LOCKED');
  check('status body has only { data: { state } }: no price, no date, no Stripe field',
    Object.keys(r.body).join() === 'data' && Object.keys(r.body.data).join() === 'state');
  r = await call('POST', '/api/billing/checkout', admin.token);
  check('POST /api/billing/<anything> is allowed in LOCKED', r.status === 200 && r.reached);
  r = await call('GET', '/api/events', otherAdmin.token);
  check('another tenant is not affected by this tenant being LOCKED', r.reached);
  const msgs = JSON.stringify([BILLING_READ_ONLY_MESSAGE, BILLING_LOCKED_MESSAGE]);
  check('the two messages mention no price or plan', !/\$|price|plan|stripe/i.test(msgs));

  console.log('\n=== GRACE, end dates, statuses');
  await setOverride(tenant, 'GRACE');
  r = await call('PATCH', '/api/events', admin.token);
  check('override GRACE: writes allowed', r.reached);
  await setOverride(tenant, 'LOCKED', new Date(Date.now() + 7 * DAY).toISOString());
  r = await call('GET', '/api/events', admin.token);
  check('override LOCKED with an end date next week: blocked', blockedBody(r, 'BILLING_LOCKED', BILLING_LOCKED_MESSAGE));
  await setOverride(tenant, 'LOCKED', new Date(Date.now() - 1 * DAY).toISOString());
  r = await call('PATCH', '/api/events', admin.token);
  check('override LOCKED that ended yesterday: ignored, the trial decides (FULL), writes allowed', r.reached);
  await setOverride(tenant, null, null);
  r = await call('PATCH', '/api/events', admin.token);
  check('override cleared: writes allowed again', r.reached);

  await setCols(tenant, { trial_ends_at: new Date(Date.now() - 1000).toISOString() });
  r = await call('PATCH', '/api/events', admin.token);
  check('TRIALING, trial over (no override): PATCH -> BILLING_READ_ONLY', blockedBody(r, 'BILLING_READ_ONLY', BILLING_READ_ONLY_MESSAGE));
  r = await call('GET', '/api/events', admin.token);
  check('TRIALING, trial over: GET still works', r.reached);
  await setCols(tenant, { billing_status: 'ACTIVE' });
  r = await call('PATCH', '/api/events', admin.token);
  check('ACTIVE: writes allowed', r.reached);
  await setCols(tenant, { billing_status: 'PAST_DUE', past_due_since: new Date(Date.now() - 13 * DAY).toISOString() });
  r = await call('PATCH', '/api/events', admin.token);
  check('PAST_DUE for 13 days (grace): writes allowed', r.reached);
  await setCols(tenant, { past_due_since: new Date(Date.now() - 15 * DAY).toISOString() });
  r = await call('PATCH', '/api/events', admin.token);
  check('PAST_DUE for 15 days: PATCH -> BILLING_READ_ONLY', blockedBody(r, 'BILLING_READ_ONLY', BILLING_READ_ONLY_MESSAGE));
  await setCols(tenant, { billing_status: 'CANCELED' });
  r = await call('GET', '/api/events', admin.token);
  check('CANCELED: even GET -> BILLING_LOCKED', blockedBody(r, 'BILLING_LOCKED', BILLING_LOCKED_MESSAGE));

  console.log('\n=== BILLING_ENFORCEMENT switch (tenant is CANCELED = LOCKED)');
  process.env.BILLING_ENFORCEMENT = 'off';
  r = await call('PATCH', '/api/events', admin.token);
  check('off, VERCEL_ENV unset (local / CI): the gate is off, writes allowed', r.reached);
  check(`off: no billing read at all (calls: ${r.calls.join(', ')})`, !r.calls.includes('rest:tenants') && r.calls.length === 2);
  r = await call('GET', '/api/billing/status', admin.token, 'status');
  check('off: the status route reports FULL (effective access)', r.body?.data?.state === 'FULL');
  process.env.VERCEL_ENV = 'preview';
  r = await call('PATCH', '/api/events', admin.token);
  check('off, VERCEL_ENV=preview: the gate is off', r.reached);
  process.env.VERCEL_ENV = 'production';
  r = await call('PATCH', '/api/events', admin.token);
  check('off, VERCEL_ENV=production: IGNORED, the gate is on -> BILLING_LOCKED', blockedBody(r, 'BILLING_LOCKED', BILLING_LOCKED_MESSAGE));
  r = await call('GET', '/api/billing/status', admin.token, 'status');
  check('off, VERCEL_ENV=production: status reports the real state (LOCKED)', r.body?.data?.state === 'LOCKED');
  delete process.env.VERCEL_ENV;
  process.env.BILLING_ENFORCEMENT = 'on';
  r = await call('PATCH', '/api/events', admin.token);
  check('BILLING_ENFORCEMENT=on (anything but "off"): the gate is on', blockedBody(r, 'BILLING_LOCKED', BILLING_LOCKED_MESSAGE));
  delete process.env.BILLING_ENFORCEMENT;
  r = await call('PATCH', '/api/events', admin.token);
  check('BILLING_ENFORCEMENT unset: the gate is on', blockedBody(r, 'BILLING_LOCKED', BILLING_LOCKED_MESSAGE));

  console.log('\n=== authentication errors are unchanged');
  r = await call('PATCH', '/api/events', null);
  check('no token: 401 AUTH_REQUIRED (the gate is never reached)', r.status === 401 && r.body?.error?.code === 'AUTH_REQUIRED' && !r.reached);
  r = await call('PATCH', '/api/events', 'not-a-token');
  check('bad token: 401 INVALID_TOKEN', r.status === 401 && r.body?.error?.code === 'INVALID_TOKEN' && !r.reached);

  console.log('\n=== fail open: if the billing lookup errors, log and allow');
  await setCols(tenant, { billing_status: 'CANCELED' }); // LOCKED, so a pass can only come from failing open
  const logged: string[] = [];
  const realError = console.error;
  console.error = (...a: unknown[]) => { logged.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); };
  try {
    psql(`ALTER TABLE public.tenants RENAME COLUMN billing_override_until TO billing_override_until_broken;`);
    r = await call('PATCH', '/api/events', admin.token);
    check('lookup errors (column renamed): the request is ALLOWED', r.status === 200 && r.reached);
    check('and the error is logged once with console.error ("fail open", the tenant id, a message)',
      logged.length === 1 && /fail open/.test(logged[0]) && logged[0].includes(tenant), logged.join(' | ').slice(0, 300));
    check('the log has no token and no key', !/eyJ|Bearer/.test(logged.join(' ')));
    logged.length = 0;
    r = await call('GET', '/api/billing/status', admin.token, 'status');
    check('status route on a lookup error: 500 INTERNAL_ERROR in the standard envelope (never an empty body)',
      r.status === 500 && r.body?.error?.code === 'INTERNAL_ERROR' && typeof r.body?.error?.message === 'string');
    r = await call('DELETE', '/api/members/me', member.token);
    check('allowlisted routes do not even try the lookup', r.reached && !r.calls.includes('rest:tenants'));
  } finally {
    psql(`ALTER TABLE public.tenants RENAME COLUMN billing_override_until_broken TO billing_override_until;`);
    console.error = realError;
  }
  check('the column is back', psql(`select count(*) from information_schema.columns where table_schema='public' and table_name='tenants' and column_name='billing_override_until';`) === '1');
  r = await call('PATCH', '/api/events', admin.token);
  check('after the repair the gate blocks again (CANCELED -> BILLING_LOCKED)', blockedBody(r, 'BILLING_LOCKED', BILLING_LOCKED_MESSAGE));
}

main()
  .then(() => {
    globalThis.fetch = realFetch;
    console.log(failed === 0 ? `\nALL PASSED (${passed} checks)` : `\n${failed} FAILED (of ${passed + failed})`);
    process.exit(failed === 0 ? 0 : 1);
  })
  .catch((e) => {
    console.error('\nERROR', e);
    console.error('If this stopped during the fail-open part, run `supabase db reset` before anything else.');
    process.exit(1);
  });
