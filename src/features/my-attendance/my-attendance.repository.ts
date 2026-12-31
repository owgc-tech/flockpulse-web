import { createClient } from '@supabase/supabase-js';
import { sortNewestFirst } from '@/src/features/reports/absenceReasons';
import { deriveMyAttendanceItem, windowStart } from './my-attendance.helpers';
import type { MyAttendanceItem } from './my-attendance.types';

// FP-336. Data is read with the service role, so scoping is done here: every query filters on the
// caller's tenant, and every attendance or self-report query also filters on the caller's member id.
// The base set is the member's own event_attendees rows, the same base the coordinator's reports use
// (FP-323), so the member's page and the reports agree.
//
// Reads are batched: the number of queries grows with the number of 200-id chunks, never with the
// number of rows. The platform returns at most 1000 rows per request (supabase/config.toml max_rows),
// so the attendee read pages and each chunk stays well under that.
//
// Never selected: leader_note, confirmed_by, reason, feedback, star_rating, self_report_id.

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

interface EventRow {
  id: string;
  name: string;
  start_datetime: string;
  end_datetime: string;
  event_type_id: string | null;
}

interface AttendanceRow {
  event_id: string;
  attendance_status: 'ATTENDED' | 'DID_NOT_ATTEND';
  confirmation_type: string | null;
}

interface SelfReportRow {
  event_id: string;
  self_report_status: string;
  confirmation_status: string;
}

export async function listMyAttendance(
  tenantId: string,
  memberId: string,
  now: Date = new Date()
): Promise<MyAttendanceItem[]> {
  const db = serviceClient();

  // 1. The member's own expected-attendee rows, every page. Ordered by id so pages do not overlap or skip.
  const eventIdSet = new Set<string>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db
      .from('event_attendees')
      .select('event_id')
      .eq('tenant_id', tenantId)
      .eq('member_id', memberId)
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const rows = (data ?? []) as { event_id: string }[];
    for (const r of rows) eventIdSet.add(r.event_id);
    if (rows.length < PAGE) break;
  }
  if (eventIdSet.size === 0) return [];

  // 3. The tenant's Announcement type (at most one). Announcements use acknowledgements, not attendance.
  const { data: announcementType, error: typeError } = await db
    .from('event_types')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('system_key', 'ANNOUNCEMENT')
    .maybeSingle();
  if (typeError) throw typeError;
  const announcementTypeId = (announcementType as { id: string } | null)?.id ?? null;

  const from = windowStart(now).toISOString();
  const to = now.toISOString();
  const items: MyAttendanceItem[] = [];

  for (const idChunk of chunkList([...eventIdSet])) {
    // 2. Events of this tenant that started in the last 12 months and not in the future.
    const { data: eventData, error: eventError } = await db
      .from('events')
      .select('id, name, start_datetime, end_datetime, event_type_id')
      .eq('tenant_id', tenantId)
      .in('id', idChunk)
      .gte('start_datetime', from)
      .lte('start_datetime', to);
    if (eventError) throw eventError;
    const events = ((eventData ?? []) as EventRow[]).filter(
      (e) => announcementTypeId === null || e.event_type_id !== announcementTypeId
    );
    if (events.length === 0) continue;
    const ids = events.map((e) => e.id);

    // 4-6. Effective status, the member's own attendance rows and self-reports for these events.
    const [statusRes, attendanceRes, reportRes] = await Promise.all([
      db.rpc('get_events_effective_statuses', { p_tenant_id: tenantId, p_event_ids: ids }),
      db
        .from('attendance')
        .select('event_id, attendance_status, confirmation_type')
        .eq('tenant_id', tenantId)
        .eq('member_id', memberId)
        .in('event_id', ids),
      db
        .from('member_attendance_reports')
        .select('event_id, self_report_status, confirmation_status')
        .eq('tenant_id', tenantId)
        .eq('member_id', memberId)
        .in('event_id', ids),
    ]);
    if (statusRes.error) throw statusRes.error;
    if (attendanceRes.error) throw attendanceRes.error;
    if (reportRes.error) throw reportRes.error;

    const statusByEvent = new Map<string, string>();
    for (const r of (statusRes.data ?? []) as { event_id: string; effective_status: string }[]) {
      statusByEvent.set(r.event_id, r.effective_status);
    }
    const attendanceByEvent = new Map<string, AttendanceRow>();
    for (const r of (attendanceRes.data ?? []) as AttendanceRow[]) attendanceByEvent.set(r.event_id, r);
    const reportByEvent = new Map<string, SelfReportRow>();
    for (const r of (reportRes.data ?? []) as SelfReportRow[]) reportByEvent.set(r.event_id, r);

    // 7. Build the items; events that do not belong in the history come back null and are dropped.
    for (const e of events) {
      const effectiveStatus = statusByEvent.get(e.id);
      if (!effectiveStatus) continue;
      const attendance = attendanceByEvent.get(e.id) ?? null;
      const report = reportByEvent.get(e.id) ?? null;
      const derived = deriveMyAttendanceItem({
        effectiveStatus,
        attendance: attendance
          ? { attendance_status: attendance.attendance_status, confirmation_type: attendance.confirmation_type }
          : null,
        selfReport: report
          ? { self_report_status: report.self_report_status, confirmation_status: report.confirmation_status }
          : null,
      });
      if (!derived) continue;
      items.push({
        event_id: e.id,
        event_name: e.name,
        start_datetime: e.start_datetime,
        end_datetime: e.end_datetime,
        status: derived.status,
        source: derived.source,
      });
    }
  }

  return sortNewestFirst(items);
}
