/**
 * FP-315: an event left with an empty target still saves, publishes and reads correctly through the
 * web service functions the API routes call.
 *
 * Runs against the LOCAL Supabase only (assertLocalDb) with migration 20261210000095 applied
 * (`supabase db reset`). Run: npx tsx scripts/test-fp315-empty-target.ts
 * It deletes the events it created at the end.
 * NOT covered: the rendered web pages and the mobile app.
 */
process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRFA0NiK7kyqHQ4t6t0p0pWMj0F-PQsf2k3Ke6EzXLo';
process.env.SUPABASE_SERVICE_ROLE_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU';

// FP-263: refuse to run unless the database is on this computer.
import { assertLocalDb } from './lib/assert-local-db';
assertLocalDb();

import { createClient } from '@supabase/supabase-js';
import {
  createEvent, getEventById, getEventRoster, listEvents, publishEvent, updateEvent,
} from '../src/features/events/service';

const TENANT = '00000000-0000-0000-0000-000000000001'; // seed.sql "Global Corp"
const EMPTY = { group_ids: [] as string[], member_ids: [] as string[] };
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

let failed = 0;
function check(name: string, ok: boolean) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failed++;
}
const isEmpty = (t: unknown) => {
  const v = t as { group_ids?: string[]; member_ids?: string[] };
  return v.group_ids?.length === 0 && v.member_ids?.length === 0;
};

async function main() {
  const { data: admin, error: e1 } = await db.from('members').select('id')
    .eq('tenant_id', TENANT).eq('email', 'admin@global.com').single();
  const { data: type, error: e2 } = await db.from('event_types').select('id')
    .eq('tenant_id', TENANT).eq('code', 'GENERAL').single();
  const { data: everyone, error: e3 } = await db.from('groups').select('id')
    .eq('tenant_id', TENANT).eq('system_key', 'EVERYONE').single();
  if (e1 || e2 || e3) throw e1 ?? e2 ?? e3;

  const created: string[] = [];
  const base = (name: string, days: number, target: typeof EMPTY) => ({
    tenantId: TENANT, eventTypeId: type!.id, name,
    startDatetime: new Date(Date.now() + days * 86400000).toISOString(),
    endDatetime: new Date(Date.now() + days * 86400000 + 3600000).toISOString(),
    locationName: 'Hall', locationAddress: '1 Test Street', target, actorMemberId: admin!.id,
  });

  try {
    const draft = await createEvent(base('fp315 empty draft', 20, EMPTY));
    created.push(draft.id);
    check('create a draft with an empty target', isEmpty(draft.target));
    await publishEvent(draft.id, TENANT);
    const published = await getEventById(draft.id, TENANT);
    check('publish it', published.status === 'SCHEDULED' && isEmpty(published.target));
    check('its roster is empty', (await getEventRoster(draft.id, TENANT)).length === 0);

    const full = await createEvent(base('fp315 emptied later', 21, { group_ids: [everyone!.id], member_ids: [] }));
    created.push(full.id);
    await publishEvent(full.id, TENANT);
    check('setup: invited before emptying', (await getEventRoster(full.id, TENANT)).length > 0);
    await updateEvent(full.id, TENANT, { target: EMPTY, actorMemberId: admin!.id });
    check('empty the target of a scheduled event', (await getEventRoster(full.id, TENANT)).length === 0);
    await updateEvent(full.id, TENANT, { name: 'fp315 renamed', target: EMPTY, actorMemberId: admin!.id });
    const renamed = await getEventById(full.id, TENANT);
    check('save it again while empty', renamed.name === 'fp315 renamed' && renamed.status === 'SCHEDULED' && isEmpty(renamed.target));

    const list = await listEvents(TENANT, { limit: 100 });
    const rows = (list as unknown as { events?: { id: string; target: unknown }[]; data?: { id: string; target: unknown }[] });
    const items = rows.events ?? rows.data ?? [];
    check('both appear in the event list with an empty target',
      created.every((id) => items.some((r) => r.id === id && isEmpty(r.target))));
  } finally {
    if (created.length > 0) await db.from('events').delete().eq('tenant_id', TENANT).in('id', created);
  }

  console.log(failed === 0 ? '\nALL PASSED' : `\n${failed} FAILED`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
