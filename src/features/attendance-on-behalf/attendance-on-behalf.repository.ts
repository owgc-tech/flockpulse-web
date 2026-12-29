import { createClient } from '@supabase/supabase-js';
import { getAssignedMemberIds } from '@/src/features/confirmations/confirmation.repository';
import { ALREADY_RECORDED_MESSAGE, type OnBehalfInput } from './attendance-on-behalf.helpers';
import type { OnBehalfResult, PendingOnBehalfRow } from './attendance-on-behalf.types';

// FP-334. Reads are batched: the number of queries grows with the number of 200-id chunks, never
// with the number of rows. The platform returns at most 1000 rows per request, so every read pages.

function serviceClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

const PAGE = 1000;
const CHUNK = 200;

function chunkList<T>(items: T[], size = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function readAllPages<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>
): Promise<T[]> {
  const all: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw error;
    const rows = data ?? [];
    all.push(...rows);
    if (rows.length < PAGE) return all;
  }
}

function codeError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

export async function getEventExistsForTenant(tenantId: string, eventId: string): Promise<boolean> {
  const { count } = await serviceClient()
    .from('events')
    .select('id', { count: 'exact', head: true })
    .eq('id', eventId)
    .eq('tenant_id', tenantId);
  return (count ?? 0) > 0;
}

export async function isAnnouncementEvent(tenantId: string, eventId: string): Promise<boolean> {
  const db = serviceClient();
  const { data: ev } = await db.from('events').select('event_type_id').eq('id', eventId).eq('tenant_id', tenantId).maybeSingle();
  if (!ev) return false;
  const { data: type } = await db
    .from('event_types').select('system_key').eq('id', (ev as { event_type_id: string }).event_type_id).eq('tenant_id', tenantId).maybeSingle();
  return (type as { system_key: string | null } | null)?.system_key === 'ANNOUNCEMENT';
}

export async function isExpectedAttendee(tenantId: string, eventId: string, memberId: string): Promise<boolean> {
  const { count } = await serviceClient()
    .from('event_attendees')
    .select('id', { count: 'exact', head: true })
    .eq('tenant_id', tenantId)
    .eq('event_id', eventId)
    .eq('member_id', memberId);
  return (count ?? 0) > 0;
}

export async function checkBlockedByGuard(eventId: string): Promise<boolean> {
  const { data } = await serviceClient().rpc('block_actions_on_cancelled_or_locked', { p_event_id: eventId });
  return data === true;
}

export async function getEventEffectiveStatus(eventId: string): Promise<string | null> {
  const { data } = await serviceClient().rpc('get_event_effective_status', { p_event_id: eventId });
  return data ?? null;
}

export { getAssignedMemberIds };

/** Calls record_attendance_on_behalf(). Database errors become coded errors; anything else is rethrown. */
export async function callRecordAttendanceOnBehalf(
  tenantId: string,
  actorMemberId: string,
  input: OnBehalfInput
): Promise<OnBehalfResult> {
  const { data, error } = await serviceClient().rpc('record_attendance_on_behalf', {
    p_tenant_id: tenantId,
    p_event_id: input.eventId,
    p_member_id: input.memberId,
    p_attendance_status: input.attendanceStatus,
    p_actor_member_id: actorMemberId,
    p_reason: input.reason,
  });

  if (error) {
    const msg = error.message ?? '';
    if (msg.includes('CONFIRMATION_NOT_ALLOWED') || (error as { code?: string }).code === '23505') {
      throw codeError('CONFIRMATION_NOT_ALLOWED', ALREADY_RECORDED_MESSAGE);
    }
    if (msg.includes('FORBIDDEN_SCOPE')) throw codeError('FORBIDDEN_SCOPE', 'Member is not an expected attendee of this event');
    if (msg.includes('VALIDATION_ERROR')) throw codeError('VALIDATION_ERROR', 'Invalid attendance record');
    throw error;
  }

  const row = Array.isArray(data) ? data[0] : data;
  return { attendance_id: row.attendance_id, version: row.version, confirmed_at: row.confirmed_at };
}

/**
 * Members a caller can still record attendance for. Bounded: only events that ended within the
 * longest possible window (720 hours) are looked at, so the list holds at most
 * (events ended in the last 30 days) x (members expected at them).
 */
export async function getPendingOnBehalf(
  tenantId: string,
  callerId: string,
  assignedOnly: boolean
): Promise<PendingOnBehalfRow[]> {
  let assigned: Set<string> | null = null;
  if (assignedOnly) {
    const ids = await getAssignedMemberIds(tenantId, callerId);
    if (ids.length === 0) return [];
    assigned = new Set(ids);
  }

  const db = serviceClient();
  const now = new Date();
  const since = new Date(now.getTime() - 720 * 3600 * 1000).toISOString();

  // 1. Events that ended inside the longest possible window (not DRAFT or CANCELLED).
  type EventRow = {
    id: string; name: string; start_datetime: string; end_datetime: string;
    location_name: string | null; event_type_id: string;
  };
  const events = await readAllPages<EventRow>((from, to) =>
    db.from('events')
      .select('id, name, start_datetime, end_datetime, location_name, event_type_id')
      .eq('tenant_id', tenantId)
      .not('status', 'in', '(DRAFT,CANCELLED)')
      .gte('end_datetime', since)
      .lt('end_datetime', now.toISOString())
      .order('id')
      .range(from, to)
  );
  if (events.length === 0) return [];

  // 2. Drop announcement-type events.
  const { data: annType } = await db.from('event_types').select('id').eq('tenant_id', tenantId).eq('system_key', 'ANNOUNCEMENT').maybeSingle();
  const announcementTypeId = (annType as { id: string } | null)?.id ?? null;
  const notAnnouncement = events.filter((e) => e.event_type_id !== announcementTypeId);

  // 3. Keep only COMPLETED (the tenant's window is applied by the database function).
  const completedIds = new Set<string>();
  for (const part of chunkList(notAnnouncement.map((e) => e.id))) {
    const { data, error } = await db.rpc('get_events_effective_statuses', { p_tenant_id: tenantId, p_event_ids: part });
    if (error) throw error;
    for (const s of (data ?? []) as { event_id: string; effective_status: string }[]) {
      if (s.effective_status === 'COMPLETED') completedIds.add(s.event_id);
    }
  }
  const completed = notAnnouncement.filter((e) => completedIds.has(e.id));
  if (completed.length === 0) return [];
  const eventById = new Map(completed.map((e) => [e.id, e]));

  // 4. Expected attendees, 5. existing reports, 6. existing attendance: per chunk of events.
  type Pair = { event_id: string; member_id: string };
  const candidates: Pair[] = [];
  const taken = new Set<string>();
  for (const part of chunkList(completed.map((e) => e.id))) {
    const attendees = await readAllPages<Pair>((from, to) =>
      db.from('event_attendees').select('event_id, member_id').eq('tenant_id', tenantId).in('event_id', part).order('id').range(from, to)
    );
    for (const a of attendees) {
      if (a.member_id === callerId) continue;
      if (assigned && !assigned.has(a.member_id)) continue;
      candidates.push(a);
    }
    const reports = await readAllPages<Pair>((from, to) =>
      db.from('member_attendance_reports').select('event_id, member_id').eq('tenant_id', tenantId).in('event_id', part).order('id').range(from, to)
    );
    const recorded = await readAllPages<Pair>((from, to) =>
      db.from('attendance').select('event_id, member_id').eq('tenant_id', tenantId).in('event_id', part).order('id').range(from, to)
    );
    for (const r of [...reports, ...recorded]) taken.add(`${r.event_id}:${r.member_id}`);
  }
  const open = candidates.filter((c) => !taken.has(`${c.event_id}:${c.member_id}`));
  if (open.length === 0) return [];

  // 7. Names, and drop removed members.
  const memberIds = [...new Set(open.map((c) => c.member_id))];
  const names = new Map<string, { first: string; last: string }>();
  for (const part of chunkList(memberIds)) {
    const { data, error } = await db
      .from('members').select('id, first_name, last_name').eq('tenant_id', tenantId).is('deleted_at', null).in('id', part);
    if (error) throw error;
    for (const m of (data ?? []) as { id: string; first_name: string; last_name: string }[]) {
      names.set(m.id, { first: m.first_name, last: m.last_name });
    }
  }

  const rows: PendingOnBehalfRow[] = [];
  for (const c of open) {
    const n = names.get(c.member_id);
    const e = eventById.get(c.event_id);
    if (!n || !e) continue;
    rows.push({
      event_id: e.id, event_name: e.name, event_start_datetime: e.start_datetime, event_end_datetime: e.end_datetime,
      event_location_name: e.location_name, member_id: c.member_id, member_first_name: n.first, member_last_name: n.last,
    });
  }
  rows.sort((a, b) =>
    a.event_end_datetime !== b.event_end_datetime ? (a.event_end_datetime < b.event_end_datetime ? 1 : -1)
    : a.member_last_name.localeCompare(b.member_last_name) || a.member_first_name.localeCompare(b.member_first_name));
  return rows;
}
