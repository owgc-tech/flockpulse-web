/**
 * FP-333: Admin tier can hide and unhide a feedback comment; ratings still count.
 * Run: npx tsx scripts/test-fp333-hide-feedback.ts   (local Supabase, after supabase db reset)
 */

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRFA0NiK7kyqHQ4t6t0p0pWMj0F-PQsf2k3Ke6EzXLo';
process.env.SUPABASE_SERVICE_ROLE_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU';

// FP-263: refuse to run unless the database is on this computer.
import { assertLocalDb } from './lib/assert-local-db';
assertLocalDb();

import { execFileSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'node:fs';
import { setFeedbackHidden } from '../src/features/event-feedback/event-feedback.service';
import { getDashboardStats } from '../src/features/reports/report.repository';

const svc = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const stamp = Date.now();

let passed = 0, failed = 0;
function check(label: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`  PASS  ${label}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? '  -> ' + detail : ''}`); }
}
function must<T>(r: { data: T | null; error: unknown }, what: string): T {
  if (r.error || r.data === null) throw new Error(`${what}: ${JSON.stringify(r.error)}`);
  return r.data;
}
const PSQL = ['exec', '-i', 'supabase_db_flockpulse-web', 'psql', '-U', 'postgres', '-d', 'postgres'];
function psql(sql: string): string {
  return execFileSync('docker', [...PSQL, '-At', '-F', '|', '-v', 'ON_ERROR_STOP=1', '-q'], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}
async function codeOf(p: Promise<unknown>): Promise<string> {
  try { await p; return 'NO_ERROR'; } catch (e) { return (e as { code?: string }).code ?? 'NO_CODE'; }
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const tenants: string[] = [];

async function community(label: string) {
  const T = must(await svc.from('tenants').insert({ name: `FP333-${label}-${stamp}` }).select('id').single(), 'tenant').id as string;
  tenants.push(T);
  const etId = must(await svc.from('event_types').insert({ tenant_id: T, name: 'ET', code: 'F' + (stamp % 1000) }).select('id').single(), 'et').id as string;
  must(await svc.from('tenants').update({ attendance_window_hours: 720 }).eq('id', T).select('id'), 'tenant settings');
  const mk = async (first: string, role = 'MEMBER') => {
    const m = must(await svc.from('members').insert({
      tenant_id: T, user_id: crypto.randomUUID(), email: `${first.toLowerCase()}-${stamp}@example.test`, role,
      first_name: first, last_name: `Last${first}${stamp}`, gender: 'FEMALE', marital_status: 'SINGLE',
    }).select('id').single(), first) as { id: string };
    return { id: m.id, first, last: `Last${first}${stamp}` };
  };
  const members: Record<string, { id: string; first: string; last: string }> = {};
  members.admin = await mk('Adm' + label, 'ADMIN');
  for (const n of ['A', 'B', 'C', 'D', 'E', 'F']) members[n] = await mk(n + label);
  const mkEvent = async (name: string, daysFromNow: number) => {
    const day = 864e5;
    const e = must(await svc.from('events').insert({
      tenant_id: T, event_type_id: etId, name: `${name}-${stamp}`,
      start_datetime: new Date(Date.now() + daysFromNow * day).toISOString(), end_datetime: new Date(Date.now() + daysFromNow * day + 72e5).toISOString(),
      location_name: 'Hall', location_address: '1 Main St', target: {}, status: 'SCHEDULED', owner_member_id: members.admin.id, guests_allowed: true,
    }).select('id').single(), name) as { id: string };
    for (const m of Object.values(members)) must(await svc.from('event_attendees').upsert({ tenant_id: T, event_id: e.id, member_id: m.id }, { onConflict: 'event_id,member_id' }).select('event_id'), 'attendee');
    return e.id;
  };
  return { T, members, mkEvent };
}


type Entry = Record<string, unknown>;
const keysOf = (e: Entry) => Object.keys(e).sort();
const board = async (T: string, memberId: string, role: Parameters<typeof getDashboardStats>[2], eventId: string, includeHidden?: boolean) =>
  getDashboardStats(T, memberId, role, eventId, includeHidden === undefined ? undefined : { includeHidden });
const flag = (id: string) => psql(`SELECT is_hidden FROM event_feedback WHERE id='${id}'`);
const auditRows = (T: string, id: string) =>
  Number(psql(`SELECT count(*) FROM audit_logs WHERE tenant_id='${T}' AND entity_type='event_feedback' AND entity_id='${id}'`));
const auditCount = (T: string, id: string, action: string) =>
  Number(psql(`SELECT count(*) FROM audit_logs WHERE tenant_id='${T}' AND entity_type='event_feedback' AND entity_id='${id}' AND action='${action}'`));

async function main() {
  const one = await community('One');
  const two = await community('Two');
  const E1 = await one.mkEvent('Past1', -3);
  const F1 = await two.mkEvent('PastTwo', -3);
  const m = one.members, m2 = two.members;
  const phrase = `hide-phrase-${stamp}`;
  const otherA = `visible-a-${stamp}`;
  const otherB = `visible-b-${stamp}`;
  const phraseTwo = `two-phrase-${stamp}`;
  const ins = async (T: string, eventId: string, star: number | null, text: string | null) =>
    must(await svc.from('event_feedback').insert({ tenant_id: T, event_id: eventId, star_rating: star, feedback: text }).select('id').single(), 'feedback').id as string;
  const idH = await ins(one.T, E1, 2, phrase);
  const idA = await ins(one.T, E1, 5, otherA);
  const idB = await ins(one.T, E1, 4, otherB);
  const idR = await ins(one.T, E1, 3, null); // rating only, no comment
  const idTwo = await ins(two.T, F1, 1, phraseTwo);

  console.log('=== Schema');
  check('is_hidden exists, NOT NULL, default false',
    psql(`SELECT is_nullable||','||column_default FROM information_schema.columns WHERE table_name='event_feedback' AND column_name='is_hidden'`) === 'NO,false');
  check('event_feedback still has no timestamp or date column',
    Number(psql(`SELECT count(*) FROM information_schema.columns WHERE table_name='event_feedback' AND (data_type LIKE 'timestamp%' OR data_type='date' OR data_type LIKE 'time%')`)) === 0);
  check('event_feedback columns are exactly id, tenant_id, event_id, star_rating, feedback, is_hidden',
    psql(`SELECT string_agg(column_name, ',' ORDER BY column_name) FROM information_schema.columns WHERE table_schema='public' AND table_name='event_feedback'`) === 'event_id,feedback,id,is_hidden,star_rating,tenant_id');
  check('new rows start visible', flag(idH) === 'f');

  console.log('\n=== Who may hide');
  for (const role of ['LEADER', 'PASTORAL_LEADER', 'MEMBER'] as const) {
    const code = await codeOf(setFeedbackHidden(one.T, m.A.id, role, idH, true));
    check(`${role} -> FORBIDDEN_SCOPE`, code === 'FORBIDDEN_SCOPE', code);
  }
  check('...and nothing changed: still visible, no audit entry', flag(idH) === 'f' && auditRows(one.T, idH) === 0);

  console.log('\n=== Board before hiding');
  const before = await board(one.T, m.A.id, 'MEMBER', E1);
  check('visible comment shown to a MEMBER', JSON.stringify(before).includes(phrase));

  console.log('\n=== Hide (ADMIN)');
  const h1 = await setFeedbackHidden(one.T, m.admin.id, 'ADMIN', idH, true);
  check('ADMIN hide returns { id, hidden: true, changed: true }', eq(h1, { id: idH, hidden: true, changed: true }), JSON.stringify(h1));
  check('flag is set', flag(idH) === 't');
  for (const [label, memberId, role] of [['MEMBER', m.A.id, 'MEMBER'], ['LEADER', m.B.id, 'LEADER']] as const) {
    const s = await board(one.T, memberId, role, E1);
    check(`${label}: the planted phrase is nowhere in the Board JSON`, !JSON.stringify(s).includes(phrase));
    check(`${label}: rating_count, average and breakdown still include the hidden rating`,
      s.rating?.rating_count === 4 && s.rating?.average === 3.5 && eq(s.rating?.breakdown, [{ star: 5, count: 1 }, { star: 4, count: 1 }, { star: 3, count: 1 }, { star: 2, count: 1 }, { star: 1, count: 0 }]),
      JSON.stringify(s.rating));
    check(`${label}: every default entry has exactly star_rating and feedback`,
      (s.rating?.feedback ?? []).length === 2 && (s.rating?.feedback ?? []).every((f) => eq(keysOf(f as Entry), ['feedback', 'star_rating'])));
    check(`${label}: no id or hidden key anywhere`, !/"id"|"hidden"/.test(JSON.stringify(s.rating)));
  }

  console.log('\n=== include_hidden');
  const adminView = await board(one.T, m.admin.id, 'ADMIN', E1, true);
  const af = (adminView.rating?.feedback ?? []) as Entry[];
  check('ADMIN with include_hidden: 3 comments, every entry is exactly id, star_rating, feedback, hidden',
    af.length === 3 && af.every((f) => eq(keysOf(f), ['feedback', 'hidden', 'id', 'star_rating'])));
  const hiddenEntry = af.find((f) => f.feedback === phrase);
  check('...the hidden comment appears with its id and hidden true', hiddenEntry?.id === idH && hiddenEntry?.hidden === true);
  check('...every other entry has an id and hidden false', af.filter((f) => f.feedback !== phrase).every((f) => f.hidden === false && typeof f.id === 'string'));
  check('...a rating-only row (no comment) is not listed', !af.some((f) => f.id === idR));
  const coordView = await board(one.T, m.A.id, 'COORDINATOR', E1, true);
  check('COORDINATOR (Admin tier) with include_hidden also gets ids', ((coordView.rating?.feedback ?? []) as Entry[]).every((f) => 'id' in f && 'hidden' in f));
  const plainAdmin = await board(one.T, m.admin.id, 'ADMIN', E1);
  check('ADMIN without the option gets the default response (no id, no phrase)', !JSON.stringify(plainAdmin.rating?.feedback).includes(phrase) && !/"id"|"hidden"/.test(JSON.stringify(plainAdmin.rating?.feedback)));
  for (const [label, memberId, role] of [['MEMBER', m.A.id, 'MEMBER'], ['LEADER', m.B.id, 'LEADER'], ['PASTORAL_LEADER', m.C.id, 'PASTORAL_LEADER']] as const) {
    const asked = await board(one.T, memberId, role, E1, true);
    const plain = await board(one.T, memberId, role, E1);
    const norm = (s: typeof asked) => ({ ...s.rating, feedback: [...(s.rating?.feedback ?? [])].map((f) => JSON.stringify(f)).sort() });
    check(`${label} sending include_hidden=true: same as default, no id key, no phrase, no error`,
      eq(norm(asked), norm(plain)) && !/"id"|"hidden"/.test(JSON.stringify(asked.rating)) && !JSON.stringify(asked).includes(phrase));
  }

  console.log('\n=== Audit');
  check('exactly one hide entry', auditCount(one.T, idH, 'hide') === 1 && auditRows(one.T, idH) === 1);
  check('the planted phrase is in no audit_logs row', Number(psql(`SELECT count(*) FROM audit_logs WHERE (COALESCE(before_value::text,'') || COALESCE(after_value::text,'')) ILIKE '%${phrase}%'`)) === 0);
  check('entity_type event_feedback, actor_id is the admin member',
    psql(`SELECT entity_type||','||actor_id FROM audit_logs WHERE entity_id='${idH}' AND action='hide'`) === `event_feedback,${m.admin.id}`);
  check('after_value keys are exactly id, event_id, is_hidden',
    psql(`SELECT string_agg(k, ',' ORDER BY k) FROM audit_logs, jsonb_object_keys(after_value) k WHERE entity_id='${idH}' AND action='hide'`) === 'event_id,id,is_hidden');
  check('no star rating or text in the entry', !/star|feedback|rating/.test(psql(`SELECT after_value::text FROM audit_logs WHERE entity_id='${idH}' AND action='hide'`)));

  console.log('\n=== Idempotent');
  const h2 = await setFeedbackHidden(one.T, m.admin.id, 'ADMIN', idH, true);
  check('hiding twice: second call changed false', h2.changed === false && h2.hidden === true);
  check('...still exactly one hide audit entry', auditCount(one.T, idH, 'hide') === 1);

  console.log('\n=== Unhide (COORDINATOR)');
  const u1 = await setFeedbackHidden(one.T, m.admin.id, 'COORDINATOR', idH, false);
  check('COORDINATOR unhide returns changed true', eq(u1, { id: idH, hidden: false, changed: true }), JSON.stringify(u1));
  check('flag cleared', flag(idH) === 'f');
  for (const [label, memberId, role] of [['MEMBER', m.A.id, 'MEMBER'], ['LEADER', m.B.id, 'LEADER']] as const) {
    check(`${label}: the comment is back`, JSON.stringify(await board(one.T, memberId, role, E1)).includes(phrase));
  }
  const u2 = await setFeedbackHidden(one.T, m.admin.id, 'ADMIN', idH, false);
  check('unhiding twice: second call changed false, exactly one unhide entry', u2.changed === false && auditCount(one.T, idH, 'unhide') === 1);
  const hc = await setFeedbackHidden(one.T, m.admin.id, 'COORDINATOR', idB, true);
  check('COORDINATOR hide works too', hc.changed === true && flag(idB) === 't');
  await setFeedbackHidden(one.T, m.admin.id, 'ADMIN', idB, false);

  console.log('\n=== Another community');
  const twoBefore = psql(`SELECT is_hidden||','||feedback FROM event_feedback WHERE id='${idTwo}'`);
  const cross = await codeOf(setFeedbackHidden(one.T, m.admin.id, 'ADMIN', idTwo, true));
  check('community Two\'s id with community One\'s context -> NOT_FOUND_IN_TENANT', cross === 'NOT_FOUND_IN_TENANT', cross);
  check('...Two\'s comment is untouched and has no audit entry', psql(`SELECT is_hidden||','||feedback FROM event_feedback WHERE id='${idTwo}'`) === twoBefore && auditRows(two.T, idTwo) === 0 && auditRows(one.T, idTwo) === 0);
  check('...and Two\'s Board still shows it', JSON.stringify(await board(two.T, m2.A.id, 'MEMBER', F1)).includes(phraseTwo));

  console.log('\n=== Bad ids');
  const unknown = await codeOf(setFeedbackHidden(one.T, m.admin.id, 'ADMIN', crypto.randomUUID(), true));
  check('unknown UUID -> NOT_FOUND_IN_TENANT', unknown === 'NOT_FOUND_IN_TENANT', unknown);
  check('non-UUID id -> VALIDATION_ERROR', (await codeOf(setFeedbackHidden(one.T, m.admin.id, 'ADMIN', 'not-a-uuid', true))) === 'VALIDATION_ERROR');
  check('non-boolean hidden -> VALIDATION_ERROR', (await codeOf(setFeedbackHidden(one.T, m.admin.id, 'ADMIN', idH, 'yes' as unknown as boolean))) === 'VALIDATION_ERROR');
  check('...none of these changed anything', flag(idH) === 'f');

  console.log('\n=== Privileges');
  const fn = 'public.set_event_feedback_hidden(uuid,uuid,boolean,uuid)';
  check('anon and authenticated cannot execute it', psql(`SELECT has_function_privilege('anon','${fn}','EXECUTE') OR has_function_privilege('authenticated','${fn}','EXECUTE')`) === 'f');
  check('service_role can', psql(`SELECT has_function_privilege('service_role','${fn}','EXECUTE')`) === 't');

  console.log('\n=== Migration idempotency');
  const snapshot = () => psql(`SELECT md5(string_agg(id::text||is_hidden::text, ',' ORDER BY id)) FROM event_feedback WHERE tenant_id IN ('${one.T}','${two.T}')`);
  const snapBefore = snapshot();
  let reapplied = true;
  try { psql(readFileSync('supabase/migrations/20261229000096_event_feedback_hide.sql', 'utf8')); } catch (e) { reapplied = false; console.log(String(e)); }
  check('applying the migration a second time succeeds with no error', reapplied);
  check('...and changes no data', snapshot() === snapBefore);

  console.log('\n=== orderAnonymousFeedback unchanged');
  const diff = execFileSync('git', ['diff', 'origin/dev', 'HEAD', '--', 'src/features/reports/anonymous-feedback.ts'], { encoding: 'utf8' });
  check('git diff origin/dev HEAD -- anonymous-feedback.ts is empty', diff === '');
}

main()
  .catch((e) => { console.error('TEST SCRIPT ERROR', e); failed++; })
  .finally(async () => {
    for (const t of tenants) {
      const { error } = await svc.from('tenants').delete().eq('id', t);
      if (error) console.error('cleanup (tenant):', error.message);
    }
    console.log(`\n${passed}/${passed + failed} checks passed${failed ? `  (${failed} FAILED)` : ''}`);
    process.exit(failed === 0 ? 0 : 1);
  });
