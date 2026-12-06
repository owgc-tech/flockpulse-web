/**
 * FP-282: agreement acceptance, database side (migration 20261130000093).
 *
 * Runs against the LOCAL Supabase only (assertLocalDb) with the migration applied (`supabase db reset`).
 * Run: npx tsx scripts/test-fp282-agreements-sql.ts
 *
 * Covers: the 10-argument create_tenant_and_founding_admin() (refusals leave nothing behind; success writes the
 * tenant, the member, one member_acceptances row and one tenant_agreement_acceptances row with the current
 * dates and the trimmed organization name, in one transaction), no person name or email in the new row,
 * the same-tenant trigger, immutability (UPDATE refused), the name CHECK, privileges (anon, authenticated,
 * service_role) and RLS, the old 8-argument function (still there, still works, writes no agreement row),
 * member_acceptance_required() not affected by the two new dates, and applying the migration file again.
 * It removes the rows it created at the end (local database only).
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
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
const SVC = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const svc = createClient(URL_, SVC);
const anon = createClient(URL_, ANON);
const run = Date.now().toString(36);

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${detail ? ` -- ${detail}` : ''}`); }
}

function psql(sql: string): string {
  return execFileSync(
    'docker',
    ['exec', '-i', 'supabase_db_flockpulse-web', 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-tA'],
    { input: sql, encoding: 'utf8' }
  ).trim();
}

const PASSWORD = 'Test-password-282!';
async function mkUser(label: string): Promise<{ id: string; email: string; client: SupabaseClient }> {
  const email = `fp282-${label}-${run}@test.local`;
  const { data, error } = await svc.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
  if (error || !data.user) throw new Error(`createUser ${label}: ${error?.message}`);
  const a = createClient(URL_, ANON);
  const { data: s, error: se } = await a.auth.signInWithPassword({ email, password: PASSWORD });
  if (se || !s.session) throw new Error(`signIn ${label}: ${se?.message}`);
  const client = createClient(URL_, ANON, { global: { headers: { Authorization: `Bearer ${s.session.access_token}` } } });
  return { id: data.user.id, email, client };
}

function args10(name: string, over: Record<string, unknown> = {}) {
  return {
    p_community_name: name, p_description: null, p_first_name: 'Fran', p_last_name: 'Founder',
    p_gender: 'FEMALE', p_marital_status: 'SINGLE', p_confirm_18: true, p_accept_terms: true,
    p_accept_agreements: true, p_organization_legal_name: 'Acme Parish Inc.', ...over,
  };
}
function args8(name: string) {
  return {
    p_community_name: name, p_description: null, p_first_name: 'Old', p_last_name: 'Path',
    p_gender: 'MALE', p_marital_status: 'SINGLE', p_confirm_18: true, p_accept_terms: true,
  };
}
async function tenantsNamed(name: string) {
  const { data } = await svc.from('tenants').select('id').eq('name', name);
  return data ?? [];
}

const createdTenants: string[] = [];

async function main() {
  console.log('=== schema');
  const cols = psql(`select column_name || ':' || is_nullable || ':' || coalesce(column_default,'') from information_schema.columns
    where table_schema='public' and table_name='legal_document_versions' and column_name in ('subscription_effective_date','dpa_effective_date') order by 1`);
  check('legal_document_versions has both new date columns, NOT NULL, with a default',
    cols.split('\n').length === 2 && cols.split('\n').every((l) => l.includes(':NO:') && l.includes('America/Toronto')), cols);
  const lv = await svc.from('legal_document_versions').select('*').single();
  check('the existing row is filled (both new dates present, today in Toronto or earlier)',
    !!lv.data?.subscription_effective_date && !!lv.data?.dpa_effective_date, JSON.stringify(lv.data));
  check('legal_document_versions is still ONE row', (await svc.from('legal_document_versions').select('id')).data?.length === 1);
  const tcols = psql(`select string_agg(column_name, ',' order by ordinal_position) from information_schema.columns where table_schema='public' and table_name='tenant_agreement_acceptances'`);
  check('tenant_agreement_acceptances columns are exactly the planned ones (no person name, no email)',
    tcols === 'id,tenant_id,accepted_by_member_id,subscription_effective_date,dpa_effective_date,organization_legal_name,accepted_at', tcols);
  check('RLS is enabled and the table has no policies',
    psql(`select relrowsecurity from pg_class where oid='public.tenant_agreement_acceptances'::regclass`) === 't' &&
    psql(`select count(*) from pg_policies where tablename='tenant_agreement_acceptances'`) === '0');
  check('two create_tenant_and_founding_admin overloads exist (8 and 10 arguments)',
    psql(`select string_agg(pronargs::text, ',' order by pronargs) from pg_proc where proname='create_tenant_and_founding_admin' and pronamespace='public'::regnamespace`) === '8,10');
  check('the 10-argument function: SECURITY DEFINER, search_path pinned, last two parameters have no default',
    psql(`select prosecdef::text || '|' || coalesce(array_to_string(proconfig, ','),'') || '|' || pronargdefaults::text from pg_proc where proname='create_tenant_and_founding_admin' and pronargs=10`) === 'true|search_path=public, pg_catalog|0');

  console.log('\n=== refusals leave nothing behind');
  const before = psql(`select (select count(*) from tenants), (select count(*) from members), (select count(*) from tenant_agreement_acceptances), (select count(*) from member_acceptances)`);
  const refusals: Array<[string, Record<string, unknown>, RegExp]> = [
    ['p_accept_agreements = false', { p_accept_agreements: false }, /Subscription Agreement/],
    ['p_accept_agreements = NULL', { p_accept_agreements: null }, /Subscription Agreement/],
    ['organization name empty', { p_organization_legal_name: '' }, /Organization legal name/],
    ['organization name only spaces', { p_organization_legal_name: '    ' }, /Organization legal name/],
    ['organization name NULL', { p_organization_legal_name: null }, /Organization legal name/],
    ['organization name 201 characters', { p_organization_legal_name: 'x'.repeat(201) }, /Organization legal name/],
  ];
  for (const [i, [label, over, re]] of refusals.entries()) {
    const u = await mkUser(`ref-${i}`);
    const name = `FP282 refused ${label} ${run}`;
    const { error } = await u.client.rpc('create_tenant_and_founding_admin', args10(name, over));
    check(`${label}: the function raises`, !!error && re.test(error.message), error?.message);
    check(`${label}: its message avoids "accept the Terms" and "confirm you are 18"`, !!error && !/accept the Terms|confirm you are 18/.test(error.message), error?.message);
    check(`${label}: no tenant row is left`, (await tenantsNamed(name)).length === 0);
    const { data: m } = await svc.from('members').select('id').eq('user_id', u.id);
    check(`${label}: no member row is left`, (m ?? []).length === 0);
  }
  check('refusals changed no row count (tenants, members, both acceptance tables)',
    psql(`select (select count(*) from tenants), (select count(*) from members), (select count(*) from tenant_agreement_acceptances), (select count(*) from member_acceptances)`) === before);
  // an earlier refusal must still win over the new ones (text mapping order)
  {
    const u = await mkUser('terms-first');
    const { error } = await u.client.rpc('create_tenant_and_founding_admin', args10(`FP282 terms first ${run}`, { p_accept_terms: false, p_accept_agreements: false }));
    check('terms missing AND agreements missing: the terms message comes first', !!error && /accept the Terms/.test(error.message), error?.message);
    const u2 = await mkUser('adult-first');
    const r2 = await u2.client.rpc('create_tenant_and_founding_admin', args10(`FP282 adult first ${run}`, { p_confirm_18: false, p_accept_agreements: false }));
    check('18+ missing AND agreements missing: the 18+ message comes first', !!r2.error && /confirm you are 18/.test(r2.error.message), r2.error?.message);
  }

  console.log('\n=== success: one transaction writes tenant, member and both acceptance rows');
  const f1 = await mkUser('founder1');
  const name1 = `FP282 Founded ${run}`;
  const ok1 = await f1.client.rpc('create_tenant_and_founding_admin', args10(name1, { p_organization_legal_name: '  Acme Parish Inc.  ' }));
  const row = (Array.isArray(ok1.data) ? ok1.data[0] : ok1.data) as { tenant_id: string; member_id: string } | null;
  check('the call succeeds and returns tenant_id and member_id', !ok1.error && !!row?.tenant_id && !!row?.member_id, ok1.error?.message);
  if (!row) throw new Error('no founder row, cannot continue');
  createdTenants.push(row.tenant_id);
  check('exactly one tenant with that name', (await tenantsNamed(name1)).length === 1);
  const mem = await svc.from('members').select('id, tenant_id, role, user_id').eq('user_id', f1.id);
  check('exactly one member: ADMIN of that tenant', mem.data?.length === 1 && mem.data[0].id === row.member_id && mem.data[0].tenant_id === row.tenant_id && mem.data[0].role === 'ADMIN');
  const ma = await svc.from('member_acceptances').select('*').eq('member_id', row.member_id);
  check('one member_acceptances row (terms, privacy, 18+)', ma.data?.length === 1 && ma.data[0].tenant_id === row.tenant_id && ma.data[0].confirmed_18_plus === true);
  const ta = await svc.from('tenant_agreement_acceptances').select('*').eq('tenant_id', row.tenant_id);
  const t0 = ta.data?.[0];
  check('one tenant_agreement_acceptances row', ta.data?.length === 1 && !!t0, JSON.stringify(ta));
  check('...for this tenant and this member (ids only)', t0?.tenant_id === row.tenant_id && t0?.accepted_by_member_id === row.member_id);
  check('...with the CURRENT subscription and DPA dates',
    t0?.subscription_effective_date === lv.data?.subscription_effective_date && t0?.dpa_effective_date === lv.data?.dpa_effective_date);
  check('...with the TRIMMED organization legal name', t0?.organization_legal_name === 'Acme Parish Inc.', t0?.organization_legal_name);
  check('...with a time of acceptance close to now', !!t0 && Math.abs(Date.now() - new Date(t0.accepted_at).getTime()) < 5 * 60 * 1000);
  const rowText = JSON.stringify(t0);
  check('...and no person name and no email anywhere in the row',
    !rowText.includes('Fran') && !rowText.includes('Founder') && !rowText.includes(f1.email) && !rowText.includes('@'), rowText);
  const dupe = await f1.client.rpc('create_tenant_and_founding_admin', args10(`FP282 dup ${run}`));
  check('the same login again: "already registered" (unchanged behavior)', !!dupe.error && /already registered/.test(dupe.error.message), dupe.error?.message);
  check('...and it created no second tenant or agreement row', (await tenantsNamed(`FP282 dup ${run}`)).length === 0 &&
    (await svc.from('tenant_agreement_acceptances').select('id').eq('tenant_id', row.tenant_id)).data?.length === 1);

  console.log('\n=== a 200-character name is accepted');
  const f2 = await mkUser('founder2');
  const name2 = `FP282 Second ${run}`;
  const ok2 = await f2.client.rpc('create_tenant_and_founding_admin', args10(name2, { p_organization_legal_name: 'y'.repeat(200) }));
  const row2 = (Array.isArray(ok2.data) ? ok2.data[0] : ok2.data) as { tenant_id: string; member_id: string } | null;
  check('200 characters: accepted', !ok2.error && !!row2?.tenant_id, ok2.error?.message);
  if (row2) createdTenants.push(row2.tenant_id);

  console.log('\n=== same-tenant trigger, immutability, name CHECK, delete');
  if (row2) {
    const cross = await svc.from('tenant_agreement_acceptances').insert({
      tenant_id: row.tenant_id, accepted_by_member_id: row2.member_id,
      subscription_effective_date: '2001-01-01', dpa_effective_date: '2001-01-01', organization_legal_name: 'Cross',
    });
    check('a member of ANOTHER tenant is refused (same-tenant trigger)', !!cross.error && /does not belong to tenant/.test(cross.error.message), cross.error?.message);
  }
  const upd = await svc.from('tenant_agreement_acceptances').update({ accepted_at: new Date().toISOString() }).eq('tenant_id', row.tenant_id);
  check('UPDATE of an acceptance row is refused', !!upd.error && /cannot be changed/.test(upd.error.message), upd.error?.message);
  const updName = await svc.from('tenant_agreement_acceptances').update({ organization_legal_name: 'Other' }).eq('tenant_id', row.tenant_id);
  check('UPDATE of the organization name is refused', !!updName.error);
  const dupDates = await svc.from('tenant_agreement_acceptances').insert({
    tenant_id: row.tenant_id, accepted_by_member_id: row.member_id,
    subscription_effective_date: t0?.subscription_effective_date, dpa_effective_date: t0?.dpa_effective_date, organization_legal_name: 'Again',
  });
  check('a second row for the same tenant and the same two dates is refused (UNIQUE)', !!dupDates.error);
  for (const [label, value] of [['empty', ''], ['spaces only', '   '], ['201 characters', 'z'.repeat(201)]] as const) {
    const r = await svc.from('tenant_agreement_acceptances').insert({
      tenant_id: row.tenant_id, accepted_by_member_id: row.member_id,
      subscription_effective_date: '2002-02-02', dpa_effective_date: '2002-02-02', organization_legal_name: value,
    });
    check(`table CHECK refuses an organization name that is ${label}`, !!r.error && /check/i.test(r.error.message), r.error?.message);
  }
  const extra = await svc.from('tenant_agreement_acceptances').insert({
    tenant_id: row.tenant_id, accepted_by_member_id: row.member_id,
    subscription_effective_date: '2003-03-03', dpa_effective_date: '2003-03-03', organization_legal_name: 'Later Version',
  }).select('id').single();
  check('a row for a NEW pair of dates is accepted (a later version)', !extra.error && !!extra.data?.id, extra.error?.message);
  const del = await svc.from('tenant_agreement_acceptances').delete().eq('id', extra.data?.id ?? '');
  check('DELETE stays allowed (closing a community deletes by hand)', !del.error, del.error?.message);

  console.log('\n=== privileges');
  for (const role of ['anon', 'authenticated']) {
    for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
      check(`${role} has no ${priv} on tenant_agreement_acceptances`,
        psql(`select has_table_privilege('${role}', 'public.tenant_agreement_acceptances', '${priv}')`) === 'f');
    }
  }
  check('service_role has SELECT, INSERT, UPDATE, DELETE',
    ['SELECT', 'INSERT', 'UPDATE', 'DELETE'].every((p) => psql(`select has_table_privilege('service_role', 'public.tenant_agreement_acceptances', '${p}')`) === 't'));
  const anonRead = await anon.from('tenant_agreement_acceptances').select('*');
  check('anon cannot read the table over the API', !!anonRead.error || (anonRead.data ?? []).length === 0);
  const authRead = await f1.client.from('tenant_agreement_acceptances').select('*');
  check('a signed-in founder cannot read the table over the API', !!authRead.error || (authRead.data ?? []).length === 0);
  const authWrite = await f1.client.from('tenant_agreement_acceptances').insert({
    tenant_id: row.tenant_id, accepted_by_member_id: row.member_id,
    subscription_effective_date: '2004-04-04', dpa_effective_date: '2004-04-04', organization_legal_name: 'X',
  });
  check('a signed-in founder cannot write the table over the API', !!authWrite.error);
  const fn10 = `(select oid from pg_proc where proname='create_tenant_and_founding_admin' and pronargs=10)`;
  check('10-argument function: anon cannot execute', psql(`select has_function_privilege('anon', ${fn10}, 'EXECUTE')`) === 'f');
  check('10-argument function: PUBLIC cannot execute', psql(`select count(*) from pg_proc p, aclexplode(p.proacl) a where p.oid=${fn10} and a.grantee=0`) === '0');
  check('10-argument function: authenticated and service_role can execute (runs with the founder token)',
    psql(`select has_function_privilege('authenticated', ${fn10}, 'EXECUTE') and has_function_privilege('service_role', ${fn10}, 'EXECUTE')`) === 't');
  const anonCall = await anon.rpc('create_tenant_and_founding_admin', args10(`FP282 anon ${run}`));
  check('anon cannot call it over the API', !!anonCall.error);
  check('the two new trigger functions are closed to PUBLIC, anon and authenticated',
    psql(`select count(*) from pg_proc p where proname in ('validate_tenant_agreement_acceptance_scope','refuse_tenant_agreement_acceptance_update')
          and (has_function_privilege('anon', p.oid, 'EXECUTE') or has_function_privilege('authenticated', p.oid, 'EXECUTE'))`) === '0');

  console.log('\n=== the old 8-argument function: still there, still works, writes no agreement row');
  const f3 = await mkUser('old-path');
  const name3 = `FP282 Old ${run}`;
  const old = await f3.client.rpc('create_tenant_and_founding_admin', args8(name3));
  const oldRow = (Array.isArray(old.data) ? old.data[0] : old.data) as { tenant_id: string; member_id: string } | null;
  check('the 8-argument call still succeeds (old deployed code keeps working)', !old.error && !!oldRow?.tenant_id, old.error?.message);
  if (oldRow) {
    createdTenants.push(oldRow.tenant_id);
    check('...it writes the member_acceptances row', (await svc.from('member_acceptances').select('id').eq('member_id', oldRow.member_id)).data?.length === 1);
    check('...and no tenant_agreement_acceptances row (the old function is unchanged)',
      (await svc.from('tenant_agreement_acceptances').select('id').eq('tenant_id', oldRow.tenant_id)).data?.length === 0);
  }
  check('the old function definition does not mention the new table', !psql(`select pg_get_functiondef(oid) from pg_proc where proname='create_tenant_and_founding_admin' and pronargs=8`).includes('tenant_agreement_acceptances'));

  console.log('\n=== member_acceptance_required() is not affected by the two new dates');
  check('member_acceptance_required() does not mention the new dates',
    !/subscription_effective_date|dpa_effective_date/.test(psql(`select pg_get_functiondef('public.member_acceptance_required(uuid,uuid)'::regprocedure)`)));
  const reqBefore = await svc.rpc('member_acceptance_required', { p_tenant_id: row.tenant_id, p_member_id: row.member_id });
  psql(`update public.legal_document_versions set subscription_effective_date = DATE '2031-01-01', dpa_effective_date = DATE '2031-01-01', updated_at = now() where id`);
  const reqAfter = await svc.rpc('member_acceptance_required', { p_tenant_id: row.tenant_id, p_member_id: row.member_id });
  psql(`update public.legal_document_versions set subscription_effective_date = DATE '${lv.data?.subscription_effective_date}', dpa_effective_date = DATE '${lv.data?.dpa_effective_date}' where id`);
  check('changing both agreement dates does not send an accepted member back to the acceptance screen',
    reqBefore.data === false && reqAfter.data === false, JSON.stringify([reqBefore.data, reqAfter.data]));

  console.log('\n=== applying the migration file again changes nothing');
  const snapshot = () => psql(`select
    (select count(*) from tenant_agreement_acceptances) || '|' ||
    (select md5(string_agg(pg_get_functiondef(oid), '' order by pronargs)) from pg_proc where proname='create_tenant_and_founding_admin' and pronamespace='public'::regnamespace) || '|' ||
    (select md5(string_agg(pg_get_functiondef(oid), '' order by proname)) from pg_proc where proname in ('validate_tenant_agreement_acceptance_scope','refuse_tenant_agreement_acceptance_update')) || '|' ||
    (select md5(string_agg(column_name || data_type || is_nullable || coalesce(column_default,''), ',' order by table_name, column_name)) from information_schema.columns where table_schema='public' and table_name in ('tenant_agreement_acceptances','legal_document_versions')) || '|' ||
    (select md5(string_agg(tgname, ',' order by tgname)) from pg_trigger where tgrelid='public.tenant_agreement_acceptances'::regclass and not tgisinternal) || '|' ||
    (select md5(legal_document_versions::text) from legal_document_versions) || '|' ||
    (select string_agg(has_function_privilege(r, (select oid from pg_proc where proname='create_tenant_and_founding_admin' and pronargs=10), 'EXECUTE')::text, ',' order by r) from unnest(array['anon','authenticated','service_role']) r)`);
  const s0 = snapshot();
  const sql = readFileSync('supabase/migrations/20261130000093_agreement_acceptance.sql', 'utf8');
  psql(sql);
  const s1 = snapshot();
  psql(sql);
  const s2 = snapshot();
  check('applying it once more: rows, functions, columns, triggers, dates and grants are identical', s0 === s1, `${s0}\n${s1}`);
  check('applying it twice more: still identical', s1 === s2);

  // ---- cleanup of what this script created (local database only)
  console.log('\n=== cleanup');
  try {
    const ids = createdTenants.map((t) => `'${t}'`).join(',');
    psql(`delete from tenant_agreement_acceptances where tenant_id in (${ids});
          delete from member_acceptances where tenant_id in (${ids});
          delete from audit_logs where tenant_id in (${ids});
          delete from members where tenant_id in (${ids});
          delete from tenants where id in (${ids});`);
    check('rows created by this script removed', psql(`select count(*) from tenants where id in (${ids})`) === '0');
  } catch (e) {
    console.log(`INFO  cleanup skipped: ${(e as Error).message.split('\n')[0]}`);
  }

  console.log(`\n${failed === 0 ? 'ALL PASSED' : `${failed} FAILED`} (${passed} checks passed)`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
