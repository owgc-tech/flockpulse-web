/**
 * FP-335: feedback on/off switch for the community and for each event.
 * Run: npx tsx scripts/test-fp335-feedback-switch.ts   (local Supabase, after supabase db reset)
 * The pure-helper checks at the top need no database.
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
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { isFeedbackEnabled, FEEDBACK_OFF_MESSAGE, canChangeEventFeedbackSwitch } from '../src/features/event-feedback/feedbackSetting';
import {
  callSetTenantFeedbackEnabled, callSetEventsFeedbackEnabled, getTenantFeedbackEnabled,
} from '../src/features/event-feedback/event-feedback.repository';
import { shapeTenantSettingsForViewer } from '../src/features/tenant/settingsShape';
import { getTenantSettings } from '../src/features/tenant/service';
import { createEvent, updateEvent, getEventById } from '../src/features/events/service';
import { createEventSeries, convertEventToSeries } from '../src/features/events/event-series.service';
import { computeOccurrenceDates } from '../src/features/events/event.types';
import { submitSelfReport } from '../src/features/self-reports/self-report.service';
import { getPendingSelfReports } from '../src/features/self-reports/self-report.repository';
import { getDashboardStats } from '../src/features/reports/report.repository';
import { isAdminTier, type Role } from '../src/lib/auth/middleware';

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
async function msgOf(p: Promise<unknown>): Promise<string> {
  try { await p; return 'NO_ERROR'; } catch (e) { return (e as Error).message; }
}

const tenants: string[] = [];
const HOUR = 3600e3;

async function community(label: string, opts: { feedback?: boolean } = {}) {
  const T = must(await svc.from('tenants').insert({ name: `FP335-${label}-${stamp}`, feedback_enabled: opts.feedback ?? true }).select('id').single(), 'tenant').id as string;
  tenants.push(T);
  must(await svc.from('tenants').update({ attendance_window_hours: 24 }).eq('id', T).select('id'), 'window');
  const etId = must(await svc.from('event_types').insert({ tenant_id: T, name: 'ET', code: 'F' + (stamp % 1000) }).select('id').single(), 'et').id as string;
  const annType = must(await svc.from('event_types').insert({ tenant_id: T, name: 'Ann', code: 'A' + (stamp % 1000), system_key: 'ANNOUNCEMENT' }).select('id').single(), 'ann').id as string;
  const mk = async (first: string, role = 'MEMBER') => {
    const m = must(await svc.from('members').insert({
      tenant_id: T, user_id: crypto.randomUUID(), email: `${first.toLowerCase()}-${stamp}@example.test`, role,
      first_name: first, last_name: `Last${first}`, gender: 'FEMALE', marital_status: 'SINGLE',
    }).select('id').single(), first) as { id: string };
    return m.id;
  };
  // An event that ENDED `endedMinutesAgo` minutes ago (one hour long), with the given attendees.
  const mkEvent = async (name: string, endedMinutesAgo: number, attendees: string[], o: { feedback?: boolean; typeId?: string; owner?: string | null } = {}) => {
    const end = Date.now() - endedMinutesAgo * 60e3;
    const e = must(await svc.from('events').insert({
      tenant_id: T, event_type_id: o.typeId ?? etId, name: `${name}-${stamp}`,
      start_datetime: new Date(end - HOUR).toISOString(), end_datetime: new Date(end).toISOString(),
      location_name: 'Hall', location_address: '1 Main St', target: {}, status: 'SCHEDULED',
      owner_member_id: o.owner ?? null, feedback_enabled: o.feedback ?? true,
    }).select('id').single(), name) as { id: string };
    for (const id of attendees) {
      must(await svc.from('event_attendees').upsert({ tenant_id: T, event_id: e.id, member_id: id }, { onConflict: 'event_id,member_id' }).select('event_id'), 'attendee');
    }
    return e.id;
  };
  return { T, etId, annType, mk, mkEvent };
}

const evRow = async (id: string) =>
  must(await svc.from('events').select('feedback_enabled, version, updated_at').eq('id', id).single(), 'event row') as { feedback_enabled: boolean; version: number; updated_at: string };
const auditCount = (T: string, entity: string, entityId: string) =>
  Number(psql(`SELECT count(*) FROM audit_logs WHERE tenant_id='${T}' AND entity_type='${entity}' AND entity_id='${entityId}' AND action='feedback_setting'`));
const feedbackRows = (T: string, eventId: string) =>
  Number(psql(`SELECT count(*) FROM event_feedback WHERE tenant_id='${T}' AND event_id='${eventId}'`));
const reportRows = (T: string, eventId: string, memberId: string) =>
  Number(psql(`SELECT count(*) FROM member_attendance_reports WHERE tenant_id='${T}' AND event_id='${eventId}' AND member_id='${memberId}'`));

function pureChecks() {
  console.log('=== Pure helper: effective setting');
  check('both on is on', isFeedbackEnabled(true, true) === true);
  check('community off is off', isFeedbackEnabled(false, true) === false);
  check('event off is off', isFeedbackEnabled(true, false) === false);
  check('both off is off', isFeedbackEnabled(false, false) === false);
  check('a missing or null value counts as on',
    isFeedbackEnabled(undefined, true) === true && isFeedbackEnabled(true, null) === true && isFeedbackEnabled(null, undefined) === true);
  check('an explicit off still wins over a missing other value', isFeedbackEnabled(undefined, false) === false && isFeedbackEnabled(false, undefined) === false);
  check('the off message is exact', FEEDBACK_OFF_MESSAGE === 'Feedback is turned off for this event.');

  console.log('\n=== Pure helper: who may change an event\'s switch');
  const owner = '11111111-1111-4111-8111-111111111111', other = '22222222-2222-4222-8222-222222222222';
  check('the owner may, whatever the role (Leader or Admin tier)',
    canChangeEventFeedbackSwitch({ adminTier: false, callerMemberId: owner, ownerMemberId: owner }) === true
    && canChangeEventFeedbackSwitch({ adminTier: true, callerMemberId: owner, ownerMemberId: owner }) === true);
  check('a Leader who is not the owner may not', canChangeEventFeedbackSwitch({ adminTier: false, callerMemberId: other, ownerMemberId: owner }) === false);
  check('Admin tier who is not the owner may', canChangeEventFeedbackSwitch({ adminTier: true, callerMemberId: other, ownerMemberId: owner }) === true);
  check('an event with no owner: only Admin tier may',
    canChangeEventFeedbackSwitch({ adminTier: false, callerMemberId: other, ownerMemberId: null }) === false
    && canChangeEventFeedbackSwitch({ adminTier: true, callerMemberId: other, ownerMemberId: null }) === true);
  check('no caller id and not Admin tier: not allowed (a missing id never matches a missing owner)',
    canChangeEventFeedbackSwitch({ adminTier: false, callerMemberId: null, ownerMemberId: null }) === false);

  console.log('\n=== Pure: GET /api/tenant/settings shaping (six public fields)');
  const full = {
    id: 'x', name: 'N', logo_url: null, rsvp_nudge_days_1: 1, rsvp_nudge_days_2: 2, rsvp_nudge_days_3: 3,
    attendance_window_hours: 24, feedback_enabled: false, timezone: 'UTC',
  };
  const six = ['feedback_enabled', 'logo_url', 'name', 'rsvp_nudge_days_1', 'rsvp_nudge_days_2', 'rsvp_nudge_days_3'];
  for (const role of ['LEADER', 'PASTORAL_LEADER', 'MEMBER'] as Role[]) {
    const shaped = shapeTenantSettingsForViewer(full, role) as Record<string, unknown>;
    check(`${role} gets only the 6 public fields (feedback_enabled included, value kept)`, JSON.stringify(Object.keys(shaped).sort()) === JSON.stringify(six) && shaped.feedback_enabled === false);
  }
  for (const role of ['ADMIN', 'SR_COORDINATOR', 'COORDINATOR', 'COMMUNITY_SERVANT'] as Role[]) {
    check(`${role} gets the full settings, feedback_enabled included`,
      (shapeTenantSettingsForViewer(full, role) as Record<string, unknown>).feedback_enabled === false);
  }
  check('the community switch is Admin tier only (isAdminTier)',
    (['ADMIN', 'SR_COORDINATOR', 'COORDINATOR', 'COMMUNITY_SERVANT'] as Role[]).every((r) => isAdminTier(r))
    && !(['LEADER', 'PASTORAL_LEADER', 'MEMBER'] as Role[]).some((r) => isAdminTier(r)));
}

async function main() {
  pureChecks();

  console.log('\n=== Setup');
  const c = await community('Main');
  const admin = await c.mk('AdminMain', 'ADMIN');
  const leaderOwner = await c.mk('LeaderOwn', 'LEADER');
  const leaderOther = await c.mk('LeaderOth', 'LEADER');
  const member = await c.mk('MemberMain');
  const other = await community('Other');
  const otherEvent = await other.mkEvent('OtherEv', 120, []);

  console.log('\n=== Defaults, privileges, migration twice');
  check('tenants.feedback_enabled and events.feedback_enabled exist, boolean, NOT NULL, default true',
    psql(`SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name IN ('tenants','events') AND column_name='feedback_enabled' AND data_type='boolean' AND is_nullable='NO' AND column_default='true'`) === '2');
  check('a new community and a new event default to true', (await getTenantFeedbackEnabled(c.T)) === true);
  const evDefault = await c.mkEvent('Default', 120, [member]);
  check('a new event defaults to true', (await evRow(evDefault)).feedback_enabled === true);
  const fnT = 'public.set_tenant_feedback_enabled(uuid,boolean,uuid)';
  const fnE = 'public.set_events_feedback_enabled(uuid,uuid[],boolean,uuid)';
  for (const fn of [fnT, fnE]) {
    check(`${fn}: anon, authenticated and PUBLIC cannot execute; service_role can`,
      psql(`SELECT has_function_privilege('anon','${fn}','EXECUTE') OR has_function_privilege('authenticated','${fn}','EXECUTE')`) === 'f'
      && psql(`SELECT has_function_privilege('service_role','${fn}','EXECUTE')`) === 't'
      && psql(`SELECT count(*) FROM information_schema.routine_privileges WHERE routine_schema='public' AND routine_name='${fn.split('(')[0].split('.')[1]}' AND grantee='PUBLIC'`) === '0');
  }
  const mig = readFileSync('supabase/migrations/20261229000098_feedback_switch.sql', 'utf8');
  let twice = true;
  try { psql(mig); psql(mig); } catch (e) { twice = false; console.log(String(e)); }
  check('the migration applies twice with no error', twice);
  check('...and existing values are kept (default still true on the rows made above)',
    (await getTenantFeedbackEnabled(c.T)) === true && (await evRow(evDefault)).feedback_enabled === true);

  console.log('\n=== set_tenant_feedback_enabled');
  check('turning the community off reports a change', (await callSetTenantFeedbackEnabled(c.T, false, admin)) === true);
  check('...the column is false', (await getTenantFeedbackEnabled(c.T)) === false);
  check('one audit entry: entity tenant, action feedback_setting, only the boolean, the actor recorded',
    auditCount(c.T, 'tenant', c.T) === 1
    && psql(`SELECT before_value::text||'|'||after_value::text||'|'||actor_id FROM audit_logs WHERE tenant_id='${c.T}' AND entity_type='tenant' AND action='feedback_setting'`) === `{"feedback_enabled": true}|{"feedback_enabled": false}|${admin}`);
  check('setting the same value again reports no change and writes no audit entry',
    (await callSetTenantFeedbackEnabled(c.T, false, admin)) === false && auditCount(c.T, 'tenant', c.T) === 1);
  check('turning it back on reports a change', (await callSetTenantFeedbackEnabled(c.T, true, admin)) === true && auditCount(c.T, 'tenant', c.T) === 2);
  const missing = await codeOf(callSetTenantFeedbackEnabled(crypto.randomUUID(), false, admin));
  check('an unknown community is NOT_FOUND', missing === 'NOT_FOUND', missing);
  check('getTenantSettings carries feedback_enabled', typeof (await getTenantSettings(c.T)).feedback_enabled === 'boolean');

  console.log('\n=== set_events_feedback_enabled');
  const e1 = await c.mkEvent('Fn1', 120, [member]);
  const e2 = await c.mkEvent('Fn2', 120, [member]);
  const before1 = await evRow(e1);
  check('two events switched off: 2 changes', (await callSetEventsFeedbackEnabled(c.T, [e1, e2], false, admin)) === 2);
  const after1 = await evRow(e1);
  check('both are false, version and updated_at are NOT touched',
    after1.feedback_enabled === false && (await evRow(e2)).feedback_enabled === false
    && after1.version === before1.version && after1.updated_at === before1.updated_at);
  check('one audit entry per changed event, entity event, only the boolean',
    auditCount(c.T, 'event', e1) === 1 && auditCount(c.T, 'event', e2) === 1
    && psql(`SELECT before_value::text||'|'||after_value::text FROM audit_logs WHERE tenant_id='${c.T}' AND entity_type='event' AND entity_id='${e1}' AND action='feedback_setting'`) === '{"feedback_enabled": true}|{"feedback_enabled": false}');
  check('repeating the same value changes nothing and writes no audit entry',
    (await callSetEventsFeedbackEnabled(c.T, [e1, e2], false, admin)) === 0 && auditCount(c.T, 'event', e1) === 1);
  check('only the rows whose value differs are changed (mixed call: 1 change)',
    (await callSetEventsFeedbackEnabled(c.T, [e1, evDefault], false, admin)) === 1 && auditCount(c.T, 'event', e1) === 1);
  check('an empty list returns 0', (await callSetEventsFeedbackEnabled(c.T, [], false, admin)) === 0);
  const cross = await codeOf(callSetEventsFeedbackEnabled(c.T, [e2, otherEvent], true, admin));
  check('an event of another community refuses the WHOLE call (NOT_FOUND) and changes nothing',
    cross === 'NOT_FOUND' && (await evRow(e2)).feedback_enabled === false && (await evRow(otherEvent)).feedback_enabled === true, cross);
  check('audit entries never hold anything but the boolean (no other key in any feedback_setting entry)',
    psql(`SELECT count(*) FROM audit_logs WHERE tenant_id='${c.T}' AND action='feedback_setting' AND (SELECT count(*) FROM jsonb_object_keys(after_value) k WHERE k <> 'feedback_enabled') > 0`) === '0');
  await callSetEventsFeedbackEnabled(c.T, [e1, e2, evDefault], true, admin);

  console.log('\n=== Who may change an event\'s switch (updateEvent)');
  const evOwned = await c.mkEvent('OwnedByLeader', -600, [member], { owner: leaderOwner }); // ends in 10 hours
  const vBefore = (await evRow(evOwned)).version;
  const asLeaderOwner = await updateEvent(evOwned, c.T, { feedbackEnabled: false, actorMemberId: leaderOwner, actorRole: 'LEADER' }, leaderOwner);
  check('the owner who is a Leader may change it', (await evRow(evOwned)).feedback_enabled === false && (asLeaderOwner as { feedback_enabled?: boolean }).feedback_enabled === false);
  check('a body with ONLY the switch does not bump version (no update_event_with_audit call)', (await evRow(evOwned)).version === vBefore);
  const nonOwnerLeader = await codeOf(updateEvent(evOwned, c.T, { feedbackEnabled: true, actorMemberId: leaderOther, actorRole: 'LEADER' }));
  check('a Leader who is not the owner gets FORBIDDEN_SCOPE (the new rule alone, no owner scope passed) and nothing changes',
    nonOwnerLeader === 'FORBIDDEN_SCOPE' && (await evRow(evOwned)).feedback_enabled === false, nonOwnerLeader);
  const nonOwnerLeader2 = await codeOf(updateEvent(evOwned, c.T, { feedbackEnabled: true, actorMemberId: leaderOther, actorRole: 'LEADER' }, leaderOther));
  check('...and with the existing owner scope on, too', nonOwnerLeader2 === 'FORBIDDEN_SCOPE', nonOwnerLeader2);
  await updateEvent(evOwned, c.T, { feedbackEnabled: true, actorMemberId: admin, actorRole: 'ADMIN' });
  check('Admin tier who is not the owner may', (await evRow(evOwned)).feedback_enabled === true);
  const evAdminOwned = await c.mkEvent('OwnedByAdmin', -600, [member], { owner: admin });
  await updateEvent(evAdminOwned, c.T, { feedbackEnabled: false, actorMemberId: admin, actorRole: 'COORDINATOR' });
  check('an owner who is Admin tier may', (await evRow(evAdminOwned)).feedback_enabled === false);
  const badType = await codeOf(updateEvent(evOwned, c.T, { feedbackEnabled: 'no' as unknown as boolean, actorMemberId: admin, actorRole: 'ADMIN' }));
  check('a non-boolean value is VALIDATION_ERROR', badType === 'VALIDATION_ERROR', badType);
  await updateEvent(evOwned, c.T, { name: `Renamed-${stamp}`, feedbackEnabled: false, actorMemberId: leaderOwner, actorRole: 'LEADER' }, leaderOwner);
  check('a normal edit sent together with the switch saves both (version bumps for the edit)',
    (await evRow(evOwned)).feedback_enabled === false && (await evRow(evOwned)).version === vBefore + 1);
  check('GET detail carries feedback_enabled', (await getEventById(evOwned, c.T) as { feedback_enabled?: boolean }).feedback_enabled === false);

  console.log('\n=== createEvent');
  const start = new Date(Date.now() + 48 * HOUR), end = new Date(Date.now() + 49 * HOUR);
  const base = { tenantId: c.T, eventTypeId: c.etId, startDatetime: start.toISOString(), endDatetime: end.toISOString(), locationName: 'Hall', locationAddress: '1 Main St', target: { member_ids: [member] } };
  const created = await createEvent({ ...base, name: `NewOff-${stamp}`, feedbackEnabled: false, actorMemberId: leaderOwner, actorRole: 'LEADER' }) as { id: string; owner_member_id: string };
  const createdRow = await evRow(created.id);
  check('a Leader creating with the switch off: the event is off, the creator is the owner', createdRow.feedback_enabled === false && created.owner_member_id === leaderOwner);
  const createdOn = await createEvent({ ...base, name: `NewDefault-${stamp}`, actorMemberId: leaderOwner, actorRole: 'LEADER' }) as { id: string };
  check('not sending the switch leaves it on (and writes no feedback_setting audit entry)',
    (await evRow(createdOn.id)).feedback_enabled === true && auditCount(c.T, 'event', createdOn.id) === 0);
  const noActor = await codeOf(createEvent({ ...base, name: `NoActor-${stamp}`, feedbackEnabled: false, actorRole: 'LEADER' }));
  check('no actor and not Admin tier: FORBIDDEN_SCOPE before any write', noActor === 'FORBIDDEN_SCOPE', noActor);
  const annCreated = await createEvent({ ...base, eventTypeId: c.annType, name: `Ann-${stamp}`, feedbackEnabled: false, actorMemberId: admin, actorRole: 'ADMIN' }).catch((e) => ({ error: e })) as { id?: string; error?: unknown };
  if (annCreated.id) check('an Announcement ignores the switch (never stored as false)', (await evRow(annCreated.id)).feedback_enabled === true);
  else check('an Announcement ignores the switch (never stored as false)', false, String((annCreated.error as Error)?.message));

  console.log('\n=== Series');
  const dates = computeOccurrenceDates(start, end, 'WEEKLY', 'COUNT', 3);
  const sOff = await createEventSeries({ tenantId: c.T, frequency: 'WEEKLY', occurrenceDates: dates, name: `SerOff-${stamp}`, eventTypeId: c.etId, locationName: 'Hall', locationAddress: '1 Main St', target: { member_ids: [member] }, feedbackEnabled: false, actorMemberId: admin });
  const offRows = await Promise.all(sOff.event_ids.map(evRow));
  check('a series created with the switch off: every event is off', sOff.event_ids.length === 3 && offRows.every((r) => r.feedback_enabled === false));
  const sOn = await createEventSeries({ tenantId: c.T, frequency: 'WEEKLY', occurrenceDates: dates, name: `SerOn-${stamp}`, eventTypeId: c.etId, locationName: 'Hall', locationAddress: '1 Main St', target: { member_ids: [member] }, actorMemberId: admin });
  check('a series created without the switch: every event is on', (await Promise.all(sOn.event_ids.map(evRow))).every((r) => r.feedback_enabled === true));
  const srcOff = await c.mkEvent('SrcOff', -3000, [member], { feedback: false });
  const convOff = await convertEventToSeries({ eventId: srcOff, tenantId: c.T, startDatetime: new Date(Date.now() + 50 * HOUR), endDatetime: new Date(Date.now() + 51 * HOUR), frequency: 'WEEKLY', mode: 'COUNT', countOrUntil: 3, actorMemberId: admin });
  check('convert: the new siblings inherit the SOURCE event\'s value (off), the source keeps its own',
    convOff.event_ids.length === 3 && (await Promise.all(convOff.event_ids.map(evRow))).every((r) => r.feedback_enabled === false));
  const srcOn = await c.mkEvent('SrcOn', -3000, [member], { feedback: true });
  const convOn = await convertEventToSeries({ eventId: srcOn, tenantId: c.T, startDatetime: new Date(Date.now() + 52 * HOUR), endDatetime: new Date(Date.now() + 53 * HOUR), frequency: 'WEEKLY', mode: 'COUNT', countOrUntil: 3, actorMemberId: admin });
  check('convert from an event that is on: the siblings are on', (await Promise.all(convOn.event_ids.map(evRow))).every((r) => r.feedback_enabled === true));

  console.log('\n=== Effective setting matrix: pending list value, Yes with a rating, Yes without, No');
  for (const [com, evn] of [[true, true], [true, false], [false, true], [false, false]] as [boolean, boolean][]) {
    const x = await community(`M${com ? 'T' : 'F'}${evn ? 'T' : 'F'}`, { feedback: com });
    const y1 = await x.mk('Y1'), y2 = await x.mk('Y2'), y3 = await x.mk('Y3'), n1 = await x.mk('N1');
    const ev = await x.mkEvent('Matrix', 90, [y1, y2, y3, n1], { feedback: evn });
    const effective = com && evn;
    const tag = `community ${com ? 'ON' : 'OFF'}, event ${evn ? 'ON' : 'OFF'}`;
    const pend = (await getPendingSelfReports(x.T, y1)).find((r) => r.event_id === ev);
    check(`${tag}: the pending list says feedback_enabled ${effective}`, pend?.kind === 'self_report' && pend.feedback_enabled === effective, JSON.stringify(pend));
    const withRating = await msgOf(submitSelfReport(x.T, y1, { eventId: ev, selfReportStatus: 'SELF_REPORTED_YES', starRating: 4, feedback: 'Good' }));
    if (effective) {
      check(`${tag}: a Yes with a rating and a comment is accepted and stored`, withRating === 'NO_ERROR' && feedbackRows(x.T, ev) === 1, withRating);
    } else {
      check(`${tag}: a Yes with a rating or comment is refused with the exact message, and nothing is stored`,
        withRating === FEEDBACK_OFF_MESSAGE && reportRows(x.T, ev, y1) === 0 && feedbackRows(x.T, ev) === 0, withRating);
      const code = await codeOf(submitSelfReport(x.T, y1, { eventId: ev, selfReportStatus: 'SELF_REPORTED_YES', feedback: 'Only a comment' }));
      check(`${tag}: a comment alone is refused too (VALIDATION_ERROR)`, code === 'VALIDATION_ERROR', code);
    }
    const countBefore = feedbackRows(x.T, ev);
    const without = await msgOf(submitSelfReport(x.T, y2, { eventId: ev, selfReportStatus: 'SELF_REPORTED_YES' }));
    check(`${tag}: a Yes with no rating and no comment is accepted and stores no feedback`, without === 'NO_ERROR' && feedbackRows(x.T, ev) === countBefore, without);
    const blank = await msgOf(submitSelfReport(x.T, y3, { eventId: ev, selfReportStatus: 'SELF_REPORTED_YES', feedback: '   ' }));
    check(`${tag}: a blank comment counts as none`, blank === 'NO_ERROR', blank);
    const no = await msgOf(submitSelfReport(x.T, n1, { eventId: ev, selfReportStatus: 'SELF_REPORTED_NO', reason: 'Sick' }));
    check(`${tag}: the No path is unchanged`, no === 'NO_ERROR', no);
    const noWithRating = await codeOf(submitSelfReport(x.T, n1, { eventId: ev, selfReportStatus: 'SELF_REPORTED_NO', reason: 'Sick', starRating: 3 }));
    check(`${tag}: ...and still refuses a rating on a No (an earlier rule)`, noWithRating !== 'NO_ERROR');
  }

  console.log('\n=== Pending list: Announcement rows carry false');
  const ax = await community('Ann');
  const am = await ax.mk('AnnMember');
  const annEv = await ax.mkEvent('AnnEv', 90, [am], { typeId: ax.annType });
  const annRow = (await getPendingSelfReports(ax.T, am)).find((r) => r.event_id === annEv);
  check('an Announcement row has kind announcement and feedback_enabled false', annRow?.kind === 'announcement' && annRow.feedback_enabled === false, JSON.stringify(annRow));

  console.log('\n=== Community OFF then ON restores a per-event OFF');
  const rx = await community('Restore');
  const rm = await rx.mk('RestoreM');
  const rOn = await rx.mkEvent('RestOn', 90, [rm], { feedback: true });
  const rOff = await rx.mkEvent('RestOff', 90, [rm], { feedback: false });
  const val = async () => {
    const rows = await getPendingSelfReports(rx.T, rm);
    return [rows.find((r) => r.event_id === rOn)?.feedback_enabled, rows.find((r) => r.event_id === rOff)?.feedback_enabled];
  };
  check('community ON: [event on, event off] = [true, false]', JSON.stringify(await val()) === '[true,false]', JSON.stringify(await val()));
  await callSetTenantFeedbackEnabled(rx.T, false, (await rx.mk('RestoreAdmin', 'ADMIN')));
  check('community OFF: both false at once, event values untouched in the database',
    JSON.stringify(await val()) === '[false,false]' && (await evRow(rOn)).feedback_enabled === true && (await evRow(rOff)).feedback_enabled === false);
  await callSetTenantFeedbackEnabled(rx.T, true, (await rx.mk('RestoreAdmin2', 'ADMIN')));
  check('community ON again: the per-event values are back, [true, false]', JSON.stringify(await val()) === '[true,false]', JSON.stringify(await val()));

  console.log('\n=== Board rating card');
  const bx = await community('Board');
  const bAdmin = await bx.mk('BoardAdmin', 'ADMIN');
  const bm = await bx.mk('BoardM');
  const bEv = await bx.mkEvent('BoardEv', 90, [bm], { feedback: true });
  must(await svc.from('event_feedback').insert([
    { tenant_id: bx.T, event_id: bEv, star_rating: 5, feedback: 'Great' },
    { tenant_id: bx.T, event_id: bEv, star_rating: 3, feedback: null },
  ]).select('id'), 'seed feedback');
  const stats = () => getDashboardStats(bx.T, bAdmin, 'ADMIN', bEv) as Promise<{ rating?: { rating_count: number; average: number | null }; attendance: unknown; rsvp: unknown }>;
  let s = await stats();
  check('both on: rating is present with the 2 stored ratings', s.rating?.rating_count === 2 && s.rating.average === 4);
  await callSetEventsFeedbackEnabled(bx.T, [bEv], false, bAdmin);
  s = await stats();
  check('event off: the rating key is omitted entirely; attendance and rsvp are still there',
    !('rating' in s) && 'attendance' in s && 'rsvp' in s);
  check('...and the stored feedback is untouched', feedbackRows(bx.T, bEv) === 2);
  await callSetEventsFeedbackEnabled(bx.T, [bEv], true, bAdmin);
  s = await stats();
  check('event on again: rating returns with the old feedback (2 ratings)', s.rating?.rating_count === 2);
  await callSetTenantFeedbackEnabled(bx.T, false, bAdmin);
  s = await stats();
  check('community off: the rating key is omitted', !('rating' in s));
  await callSetTenantFeedbackEnabled(bx.T, true, bAdmin);
  s = await stats();
  check('community on again: rating returns with the old feedback', s.rating?.rating_count === 2 && feedbackRows(bx.T, bEv) === 2);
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
