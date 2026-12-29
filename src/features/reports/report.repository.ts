import { createClient } from '@supabase/supabase-js';
import { getTenantFeedbackEnabled } from '@/src/features/event-feedback/event-feedback.repository';
import { getGroupMembers } from '@/src/features/assignments/service';
import { isAdminTier, type Role } from '@/src/lib/auth/middleware';
import { orderAnonymousFeedback } from './anonymous-feedback';
import { memberDisplayName } from '@/src/features/members/memberDisplay';
import { deriveSlotAttendance } from './derivedAbsence';
import { dropRemovedMemberRows, removedMemberIds } from './removedMembers';
import { resolveAbsenceReason, sortNewestFirst, type AbsenceItem, type AbsenceReasonSource } from './absenceReasons';

function serviceClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

// Intersects every provided member-id filter (group membership, RBAC leader
// scope, direct member selection) down to one effective allow-list. Returns
// null when no member-level filter applies (no restriction); returns [] when
// the intersection is empty (caller should short-circuit to no results).
async function resolveMemberIdFilter(
  tenantId: string,
  groupId: string | undefined,
  memberId: string | undefined,
  leaderScopedMemberIds: string[] | null | undefined
): Promise<string[] | null> {
  let filter: string[] | null = leaderScopedMemberIds ?? null;

  if (groupId) {
    const groupMembers = await getGroupMembers(groupId, tenantId);
    const groupMemberIds = groupMembers.map((m) => (m as unknown as { id: string }).id);
    filter = filter === null ? groupMemberIds : filter.filter((id) => groupMemberIds.includes(id));
  }

  if (memberId) {
    filter = filter === null ? [memberId] : filter.filter((id) => id === memberId);
  }

  return filter;
}

// ── RSVP report ──────────────────────────────────────────────────────────

export interface RsvpReportFilters {
  eventId?: string;
  groupId?: string;
  memberId?: string;
  leaderScopedMemberIds?: string[] | null;
}

export interface RsvpReportRow {
  event_id: string;
  event_name: string;
  event_start_datetime: string;
  member_id: string;
  first_name: string;
  last_name: string;
  rsvp_status: 'YES' | 'NO' | 'TENTATIVE' | 'NO_RESPONSE';
  rsvp_reason: string | null;
}

export async function getRsvpReport(
  tenantId: string,
  filters: RsvpReportFilters
): Promise<RsvpReportRow[]> {
  const memberIdFilter = await resolveMemberIdFilter(
    tenantId, filters.groupId, filters.memberId, filters.leaderScopedMemberIds
  );
  if (memberIdFilter !== null && memberIdFilter.length === 0) return [];

  const db = serviceClient();

  let attendeeQuery = db
    .from('event_attendees')
    .select('event_id, member_id, members(first_name, last_name), events(name, start_datetime)')
    .eq('tenant_id', tenantId);

  if (filters.eventId) attendeeQuery = attendeeQuery.eq('event_id', filters.eventId);
  if (memberIdFilter !== null) attendeeQuery = attendeeQuery.in('member_id', memberIdFilter);

  const { data: attendees, error: attendeeError } = await attendeeQuery;
  if (attendeeError) throw attendeeError;
  if (!attendees || attendees.length === 0) return [];

  const rows = attendees as Record<string, unknown>[];
  const eventIds = [...new Set(rows.map((r) => r.event_id as string))];
  const memberIds = [...new Set(rows.map((r) => r.member_id as string))];

  const { data: rsvps, error: rsvpError } = await db
    .from('rsvps')
    .select('event_id, member_id, rsvp_status, rsvp_reason')
    .eq('tenant_id', tenantId)
    .in('event_id', eventIds)
    .in('member_id', memberIds);

  if (rsvpError) throw rsvpError;

  const rsvpMap = new Map<string, { rsvp_status: string; rsvp_reason: string | null }>();
  for (const r of (rsvps ?? []) as { event_id: string; member_id: string; rsvp_status: string; rsvp_reason: string | null }[]) {
    rsvpMap.set(`${r.event_id}:${r.member_id}`, { rsvp_status: r.rsvp_status, rsvp_reason: r.rsvp_reason });
  }

  return rows.map((row) => {
    const member = (Array.isArray(row.members) ? row.members[0] : row.members) as { first_name: string; last_name: string } | null;
    const event = (Array.isArray(row.events) ? row.events[0] : row.events) as { name: string; start_datetime: string } | null;
    const eventId = row.event_id as string;
    const memberId = row.member_id as string;
    const rsvp = rsvpMap.get(`${eventId}:${memberId}`);

    return {
      event_id: eventId,
      event_name: event?.name ?? '',
      event_start_datetime: event?.start_datetime ?? '',
      member_id: memberId,
      first_name: member?.first_name ?? '',
      last_name: member?.last_name ?? '',
      rsvp_status: (rsvp?.rsvp_status as 'YES' | 'NO' | 'TENTATIVE' | undefined) ?? 'NO_RESPONSE',
      rsvp_reason: rsvp?.rsvp_status === 'NO' ? (rsvp?.rsvp_reason ?? null) : null,
    };
  });
}

export interface RsvpReportSummaryRow {
  event_id: string;
  event_name: string;
  event_start_datetime: string;
  yes_count: number;
  no_count: number;
  tentative_count: number;
  no_response_count: number;
  // DIP-FP-189-web: sum of guest_count across this event's Yes/Tentative rows
  // in the current result set — a clearly separate field, never blended into
  // the member counts above.
  total_guests: number;
}

// Per-event aggregate counts (FP-128) — same event_attendees ⋈ rsvps join as
// getRsvpReport, grouped by event instead of emitted as per-member detail rows.
// Counts reconcile to the event's event_attendees total (FP-128 AC).
export async function getRsvpReportSummary(
  tenantId: string,
  filters: RsvpReportFilters
): Promise<RsvpReportSummaryRow[]> {
  const memberIdFilter = await resolveMemberIdFilter(
    tenantId, filters.groupId, filters.memberId, filters.leaderScopedMemberIds
  );
  if (memberIdFilter !== null && memberIdFilter.length === 0) return [];

  const db = serviceClient();

  let attendeeQuery = db
    .from('event_attendees')
    .select('event_id, member_id, events(name, start_datetime)')
    .eq('tenant_id', tenantId);

  if (filters.eventId) attendeeQuery = attendeeQuery.eq('event_id', filters.eventId);
  if (memberIdFilter !== null) attendeeQuery = attendeeQuery.in('member_id', memberIdFilter);

  const { data: attendees, error: attendeeError } = await attendeeQuery;
  if (attendeeError) throw attendeeError;
  if (!attendees || attendees.length === 0) return [];

  const rows = attendees as Record<string, unknown>[];
  const eventIds = [...new Set(rows.map((r) => r.event_id as string))];
  const memberIds = [...new Set(rows.map((r) => r.member_id as string))];

  const { data: rsvps, error: rsvpError } = await db
    .from('rsvps')
    .select('event_id, member_id, rsvp_status, guest_count')
    .eq('tenant_id', tenantId)
    .in('event_id', eventIds)
    .in('member_id', memberIds);

  if (rsvpError) throw rsvpError;

  const rsvpMap = new Map<string, { rsvp_status: string; guest_count: number | null }>();
  for (const r of (rsvps ?? []) as { event_id: string; member_id: string; rsvp_status: string; guest_count: number | null }[]) {
    rsvpMap.set(`${r.event_id}:${r.member_id}`, { rsvp_status: r.rsvp_status, guest_count: r.guest_count });
  }

  const summaryByEvent = new Map<string, RsvpReportSummaryRow>();
  for (const row of rows) {
    const eventId = row.event_id as string;
    const memberId = row.member_id as string;
    const event = (Array.isArray(row.events) ? row.events[0] : row.events) as { name: string; start_datetime: string } | null;

    let summary = summaryByEvent.get(eventId);
    if (!summary) {
      summary = {
        event_id: eventId,
        event_name: event?.name ?? '',
        event_start_datetime: event?.start_datetime ?? '',
        yes_count: 0,
        no_count: 0,
        tentative_count: 0,
        no_response_count: 0,
        total_guests: 0,
      };
      summaryByEvent.set(eventId, summary);
    }

    const rsvp = rsvpMap.get(`${eventId}:${memberId}`);
    const status = rsvp?.rsvp_status;
    if (status === 'YES') summary.yes_count += 1;
    else if (status === 'NO') summary.no_count += 1;
    else if (status === 'TENTATIVE') summary.tentative_count += 1;
    else summary.no_response_count += 1;

    if ((status === 'YES' || status === 'TENTATIVE') && rsvp?.guest_count) {
      summary.total_guests += rsvp.guest_count;
    }
  }

  return [...summaryByEvent.values()];
}

// ── Attendance report ────────────────────────────────────────────────────

export interface AttendanceReportFilters {
  eventId?: string;
  groupId?: string;
  memberId?: string;
  dateFrom?: string;
  dateTo?: string;
  leaderScopedMemberIds?: string[] | null;
}

export type AttendanceReportStatus = 'ATTENDED' | 'DID_NOT_ATTEND' | 'PENDING_CONFIRMATION' | 'UNRESPONDED';

export interface AttendanceReportRow {
  event_id: string;
  event_name: string;
  event_start_datetime: string;
  member_id: string;
  first_name: string;
  last_name: string;
  self_report_status: 'SELF_REPORTED_YES' | 'SELF_REPORTED_NO' | null;
  attendance_status: 'ATTENDED' | 'DID_NOT_ATTEND' | null;
  status: AttendanceReportStatus;
  // FP-329: why the member did not attend; only on DID_NOT_ATTEND rows, null on every other status.
  // Resolved by resolveAbsenceReason. Used by the CSV export only, not shown on screen.
  reason: string | null;
}

// Four-state derivation per the DIP's Grounding Check: an `attendance` row
// (if any) always wins — it covers both leader-confirmed states and the
// auto-resolved-No path, which already writes `attendance` atomically at
// self-report time (see 20260629000008_self_reports_and_attendance.sql). A
// SELF_REPORTED_YES with no `attendance` row yet is awaiting leader
// confirmation. Anything else — no self-report and no attendance row — is a
// no-show-on-record, not just "no self-report yet".
export async function getAttendanceReport(
  tenantId: string,
  filters: AttendanceReportFilters
): Promise<AttendanceReportRow[]> {
  const memberIdFilter = await resolveMemberIdFilter(
    tenantId, filters.groupId, filters.memberId, filters.leaderScopedMemberIds
  );
  if (memberIdFilter !== null && memberIdFilter.length === 0) return [];

  const db = serviceClient();

  let eventIds: string[] | null = null;
  if (filters.eventId) {
    eventIds = [filters.eventId];
  } else if (filters.dateFrom || filters.dateTo) {
    let eventQuery = db.from('events').select('id').eq('tenant_id', tenantId);
    if (filters.dateFrom) eventQuery = eventQuery.gte('start_datetime', filters.dateFrom);
    if (filters.dateTo) eventQuery = eventQuery.lte('start_datetime', filters.dateTo);

    const { data: eventRows, error: eventError } = await eventQuery;
    if (eventError) throw eventError;
    eventIds = (eventRows ?? []).map((e: { id: string }) => e.id);
    if (eventIds.length === 0) return [];
  }

  let attendeeQuery = db
    .from('event_attendees')
    .select('event_id, member_id, members(first_name, last_name), events(name, start_datetime)')
    .eq('tenant_id', tenantId);

  if (eventIds !== null) attendeeQuery = attendeeQuery.in('event_id', eventIds);
  if (memberIdFilter !== null) attendeeQuery = attendeeQuery.in('member_id', memberIdFilter);

  const { data: attendees, error: attendeeError } = await attendeeQuery;
  if (attendeeError) throw attendeeError;
  if (!attendees || attendees.length === 0) return [];

  const rows = attendees as Record<string, unknown>[];
  const scopedEventIds = [...new Set(rows.map((r) => r.event_id as string))];
  const scopedMemberIds = [...new Set(rows.map((r) => r.member_id as string))];

  const [{ data: selfReports, error: selfReportError }, { data: attendanceRows, error: attendanceError }] = await Promise.all([
    db.from('member_attendance_reports')
      .select('event_id, member_id, self_report_status')
      .eq('tenant_id', tenantId)
      .in('event_id', scopedEventIds)
      .in('member_id', scopedMemberIds),
    db.from('attendance')
      .select('event_id, member_id, attendance_status')
      .eq('tenant_id', tenantId)
      .in('event_id', scopedEventIds)
      .in('member_id', scopedMemberIds),
  ]);

  if (selfReportError) throw selfReportError;
  if (attendanceError) throw attendanceError;

  const selfReportMap = new Map<string, string>();
  for (const r of (selfReports ?? []) as { event_id: string; member_id: string; self_report_status: string }[]) {
    selfReportMap.set(`${r.event_id}:${r.member_id}`, r.self_report_status);
  }

  const attendanceMap = new Map<string, string>();
  for (const r of (attendanceRows ?? []) as { event_id: string; member_id: string; attendance_status: string }[]) {
    attendanceMap.set(`${r.event_id}:${r.member_id}`, r.attendance_status);
  }

  // FP-329: reasons for the DID_NOT_ATTEND rows only. This function marks an absence only when an attendance
  // row exists (it does not derive one), so every such slot is a recorded absence.
  const absentSlots: AbsenceSlot[] = [];
  for (const row of rows) {
    if (attendanceMap.get(`${row.event_id as string}:${row.member_id as string}`) === 'DID_NOT_ATTEND') {
      absentSlots.push({ event_id: row.event_id as string, member_id: row.member_id as string, derived: false });
    }
  }
  const reasonBySlot = await resolveReasonsForSlots(tenantId, absentSlots);

  return rows.map((row) => {
    const member = (Array.isArray(row.members) ? row.members[0] : row.members) as { first_name: string; last_name: string } | null;
    const event = (Array.isArray(row.events) ? row.events[0] : row.events) as { name: string; start_datetime: string } | null;
    const eventId = row.event_id as string;
    const memberId = row.member_id as string;
    const key = `${eventId}:${memberId}`;

    const attendanceStatus = attendanceMap.get(key) as 'ATTENDED' | 'DID_NOT_ATTEND' | undefined;
    const selfReportStatus = selfReportMap.get(key) as 'SELF_REPORTED_YES' | 'SELF_REPORTED_NO' | undefined;

    let status: AttendanceReportStatus;
    if (attendanceStatus) {
      status = attendanceStatus;
    } else if (selfReportStatus === 'SELF_REPORTED_YES') {
      status = 'PENDING_CONFIRMATION';
    } else {
      status = 'UNRESPONDED';
    }

    return {
      event_id: eventId,
      event_name: event?.name ?? '',
      event_start_datetime: event?.start_datetime ?? '',
      member_id: memberId,
      first_name: member?.first_name ?? '',
      last_name: member?.last_name ?? '',
      self_report_status: selfReportStatus ?? null,
      attendance_status: attendanceStatus ?? null,
      status,
      reason: status === 'DID_NOT_ATTEND' ? (reasonBySlot.get(key)?.reason ?? null) : null,
    };
  });
}

// ── Shared attendance-percentage fetcher (FP-129 / FP-130) ──────────────

interface EligibleAttendanceFilters {
  eventTypeIds?: string[];
  dateFrom?: string;
  dateTo?: string;
  memberIdFilter?: string[] | null;
}

interface EligibleAttendanceRow {
  event_id: string;
  member_id: string;
  start_datetime: string;
  attendance_status: 'ATTENDED' | 'DID_NOT_ATTEND' | null;
  // FP-323: true when DID_NOT_ATTEND was derived (never self-reported by lock), not recorded.
  derived_absence?: boolean;
}

// Shared raw fetcher behind FP-129's yearly matrix and FP-130's date-range
// percentage report — both need the same official-attendance-only numerator
// (attendance.attendance_status) against the event_attendees expected-slot
// denominator, restricted to events that have actually concluded. Uses the
// bulk get_events_effective_statuses() RPC (service_role-only) rather than
// N calls to the per-event get_event_effective_status().
//
// A member-event slot with no attendance row comes back with attendance_status:
// null (pending) and callers exclude it from both numerator and denominator.
// FP-323: nothing writes an attendance row for a member who never reports (the lock
// is only a time rule), so on a LOCKED event a slot with no attendance row, no
// self-report and an active member is DERIVED here as DID_NOT_ATTEND (derived_absence
// true). It is computed on every run and never saved. Slots on COMPLETED events that
// are still open, "Yes" self-reports a leader has not confirmed, and removed members
// stay null (pending, excluded). Both callers read the result, so they agree.
//
// Every read this depends on is paged (the API caps a response at 1000 rows). A cut-off
// attendance read would now turn real ATTENDED rows into derived absences.
async function getEligibleAttendanceRows(
  tenantId: string,
  filters: EligibleAttendanceFilters
): Promise<EligibleAttendanceRow[]> {
  const db = serviceClient();

  let eventQuery = db
    .from('events')
    .select('id, start_datetime')
    .eq('tenant_id', tenantId);

  if (filters.eventTypeIds && filters.eventTypeIds.length > 0) {
    eventQuery = eventQuery.in('event_type_id', filters.eventTypeIds);
  }
  if (filters.dateFrom) eventQuery = eventQuery.gte('start_datetime', filters.dateFrom);
  if (filters.dateTo) eventQuery = eventQuery.lte('start_datetime', filters.dateTo);

  const { data: eventRows, error: eventError } = await eventQuery;
  if (eventError) throw eventError;
  if (!eventRows || eventRows.length === 0) return [];

  const candidateEvents = eventRows as { id: string; start_datetime: string }[];
  const candidateEventIds = candidateEvents.map((e) => e.id);

  const { data: statusRows, error: statusError } = await db.rpc('get_events_effective_statuses', {
    p_tenant_id: tenantId,
    p_event_ids: candidateEventIds,
  });
  if (statusError) throw statusError;

  const eligibleStatusRows = ((statusRows ?? []) as { event_id: string; effective_status: string }[])
    .filter((r) => r.effective_status === 'COMPLETED' || r.effective_status === 'LOCKED');
  const eligibleEventIds = eligibleStatusRows.map((r) => r.event_id);
  if (eligibleEventIds.length === 0) return [];
  // FP-323: events whose attendance window has closed.
  const lockedEventIds = new Set(
    eligibleStatusRows.filter((r) => r.effective_status === 'LOCKED').map((r) => r.event_id)
  );

  // FP-323: read every page (the API caps one response at 1000 rows, supabase/config.toml max_rows).
  // Ordered by id so pages do not overlap or skip.
  const PAGE = 1000;
  async function pageAll<T>(
    build: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: unknown }>
  ): Promise<T[]> {
    const out: T[] = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await build(from, from + PAGE - 1);
      if (error) throw error;
      const page = (data ?? []) as T[];
      out.push(...page);
      if (page.length < PAGE) break;
    }
    return out;
  }
  const chunk = <T,>(items: T[], size: number): T[][] => {
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
    return chunks;
  };

  const startDatetimeByEvent = new Map<string, string>();
  for (const e of candidateEvents) startDatetimeByEvent.set(e.id, e.start_datetime);

  // A fresh query per page: the builder appends to its URL on every call, so it is not reused.
  const buildAttendeeQuery = () => {
    let q = db
      .from('event_attendees')
      .select('event_id, member_id')
      .eq('tenant_id', tenantId)
      .in('event_id', eligibleEventIds);
    if (filters.memberIdFilter) q = q.in('member_id', filters.memberIdFilter);
    return q;
  };

  const slots = await pageAll<{ event_id: string; member_id: string }>(
    (from, to) => buildAttendeeQuery().order('id', { ascending: true }).range(from, to)
  );
  if (slots.length === 0) return [];
  const slotEventIds = [...new Set(slots.map((s) => s.event_id))];
  const slotMemberIds = [...new Set(slots.map((s) => s.member_id))];

  const attendanceRows = await pageAll<{
    event_id: string;
    member_id: string;
    attendance_status: 'ATTENDED' | 'DID_NOT_ATTEND';
  }>((from, to) =>
    db
      .from('attendance')
      .select('event_id, member_id, attendance_status')
      .eq('tenant_id', tenantId)
      .in('event_id', slotEventIds)
      .in('member_id', slotMemberIds)
      .order('id', { ascending: true })
      .range(from, to)
  );

  const attendanceMap = new Map<string, 'ATTENDED' | 'DID_NOT_ATTEND'>();
  for (const r of attendanceRows) {
    attendanceMap.set(`${r.event_id}:${r.member_id}`, r.attendance_status);
  }

  // FP-323: only slots on LOCKED events with no attendance row can become derived absences.
  const unrecordedLocked = slots.filter(
    (s) => lockedEventIds.has(s.event_id) && !attendanceMap.has(`${s.event_id}:${s.member_id}`)
  );

  const selfReported = new Set<string>();
  const activeMemberIds = new Set<string>();
  if (unrecordedLocked.length > 0) {
    const affectedEventIds = [...new Set(unrecordedLocked.map((s) => s.event_id))];
    const affectedMemberIds = [...new Set(unrecordedLocked.map((s) => s.member_id))];
    const affectedMemberSet = new Set(affectedMemberIds);

    // Anyone who self-reported (Yes or No) has a row here, so a pending "Yes" is never counted absent.
    // Filtered by event in chunks (short URLs); the member filter is applied in memory below.
    for (const eventChunk of chunk(affectedEventIds, 200)) {
      const reports = await pageAll<{ event_id: string; member_id: string }>((from, to) =>
        db
          .from('member_attendance_reports')
          .select('event_id, member_id')
          .eq('tenant_id', tenantId)
          .in('event_id', eventChunk)
          .order('id', { ascending: true })
          .range(from, to)
      );
      for (const r of reports) {
        if (affectedMemberSet.has(r.member_id)) selfReported.add(`${r.event_id}:${r.member_id}`);
      }
    }

    // Only active (not removed) members gain a derived absence.
    for (const memberChunk of chunk(affectedMemberIds, 200)) {
      const memberRows = await pageAll<{ id: string; deleted_at: string | null }>((from, to) =>
        db
          .from('members')
          .select('id, deleted_at')
          .eq('tenant_id', tenantId)
          .in('id', memberChunk)
          .order('id', { ascending: true })
          .range(from, to)
      );
      for (const m of memberRows) {
        if (m.deleted_at === null) activeMemberIds.add(m.id);
      }
    }
  }

  return slots.map((slot) => {
    const key = `${slot.event_id}:${slot.member_id}`;
    const { status, derived } = deriveSlotAttendance({
      recorded: attendanceMap.get(key) ?? null,
      isLocked: lockedEventIds.has(slot.event_id),
      hasSelfReport: selfReported.has(key),
      isActiveMember: activeMemberIds.has(slot.member_id),
    });
    return {
      event_id: slot.event_id,
      member_id: slot.member_id,
      start_datetime: startDatetimeByEvent.get(slot.event_id) ?? '',
      attendance_status: status,
      ...(derived && { derived_absence: true }),
    };
  });
}

function roundToOneDecimal(present: number, absent: number): number | null {
  const total = present + absent;
  if (total === 0) return null;
  return Math.round((present / total) * 1000) / 10;
}

// ── FP-129: yearly attendance matrix by event type ───────────────────────

export interface AttendanceMatrixFilters {
  eventTypeIds: string[];
  leaderScopedMemberIds?: string[] | null;
}

export interface AttendanceMatrixCell {
  year: number;
  present: number;
  absent: number;
  percent: number | null;
}

export interface AttendanceMatrixRow {
  member_id: string;
  first_name: string;
  last_name: string;
  years: AttendanceMatrixCell[];
}

export interface AttendanceMatrixResult {
  years: number[];
  rows: AttendanceMatrixRow[];
}

// Whole-history fetch (no date bounds) grouped by member x
// EXTRACT(year FROM start_datetime), computed in JS. Years are whatever's
// actually present in the data, not a hardcoded range — pre-adoption years
// are simply absent from the result, not synthesized as empty columns.
export async function getAttendanceMatrixByEventType(
  tenantId: string,
  filters: AttendanceMatrixFilters
): Promise<AttendanceMatrixResult> {
  const memberIdFilter = await resolveMemberIdFilter(
    tenantId, undefined, undefined, filters.leaderScopedMemberIds
  );
  if (memberIdFilter !== null && memberIdFilter.length === 0) return { years: [], rows: [] };

  const eligibleRows = await getEligibleAttendanceRows(tenantId, {
    eventTypeIds: filters.eventTypeIds,
    memberIdFilter,
  });
  if (eligibleRows.length === 0) return { years: [], rows: [] };

  const memberIds = [...new Set(eligibleRows.map((r) => r.member_id))];

  const db = serviceClient();
  const { data: memberRows, error: memberError } = await db
    .from('members')
    .select('id, first_name, last_name')
    .eq('tenant_id', tenantId)
    .in('id', memberIds);
  if (memberError) throw memberError;

  const memberInfo = new Map<string, { first_name: string; last_name: string }>();
  for (const m of (memberRows ?? []) as { id: string; first_name: string; last_name: string }[]) {
    memberInfo.set(m.id, { first_name: m.first_name, last_name: m.last_name });
  }

  const yearsSet = new Set<number>();
  const cellMap = new Map<string, Map<number, { present: number; absent: number }>>();

  for (const row of eligibleRows) {
    if (row.attendance_status === null) continue; // pending slot — excluded per Grounding Check
    const year = new Date(row.start_datetime).getFullYear();
    yearsSet.add(year);

    let memberYears = cellMap.get(row.member_id);
    if (!memberYears) {
      memberYears = new Map();
      cellMap.set(row.member_id, memberYears);
    }
    let cell = memberYears.get(year);
    if (!cell) {
      cell = { present: 0, absent: 0 };
      memberYears.set(year, cell);
    }
    if (row.attendance_status === 'ATTENDED') cell.present += 1;
    else cell.absent += 1;
  }

  const years = [...yearsSet].sort((a, b) => a - b);

  const rows: AttendanceMatrixRow[] = memberIds.map((memberId) => {
    const info = memberInfo.get(memberId);
    const memberYears = cellMap.get(memberId);
    return {
      member_id: memberId,
      first_name: info?.first_name ?? '',
      last_name: info?.last_name ?? '',
      years: years.map((year) => {
        const cell = memberYears?.get(year);
        return {
          year,
          present: cell?.present ?? 0,
          absent: cell?.absent ?? 0,
          percent: cell ? roundToOneDecimal(cell.present, cell.absent) : null,
        };
      }),
    };
  });

  return { years, rows };
}

// ── FP-130: date-range attendance percentage ─────────────────────────────

export type AttendanceGranularity = 'MEMBER' | 'GROUP' | 'COMMUNITY';

export interface AttendancePercentageFilters {
  eventTypeIds?: string[];
  dateFrom: string;
  dateTo: string;
  granularity: AttendanceGranularity;
  leaderScopedMemberIds?: string[] | null;
  groups?: { id: string; name: string }[];
  communityName?: string;
}

export interface AttendancePercentageRow {
  key: string;
  label: string;
  present: number;
  absent: number;
  percent: number | null;
}

// MEMBER: one row per member. GROUP: sums present/absent across each
// group's members first, then computes percent from the sums (weighted,
// not averaged, per FP-130's explicit AC). COMMUNITY: single aggregate row
// across every scoped member. Leader-tier callers never reach the COMMUNITY
// branch — report.service.ts rejects it before this function is called.
export async function getAttendancePercentage(
  tenantId: string,
  filters: AttendancePercentageFilters
): Promise<AttendancePercentageRow[]> {
  const memberIdFilter = await resolveMemberIdFilter(
    tenantId, undefined, undefined, filters.leaderScopedMemberIds
  );
  if (memberIdFilter !== null && memberIdFilter.length === 0) return [];

  const eligibleRows = await getEligibleAttendanceRows(tenantId, {
    eventTypeIds: filters.eventTypeIds,
    dateFrom: filters.dateFrom,
    dateTo: filters.dateTo,
    memberIdFilter,
  });

  const resolvedRows = eligibleRows.filter((r) => r.attendance_status !== null);

  if (filters.granularity === 'MEMBER') {
    if (resolvedRows.length === 0) return [];

    const memberIds = [...new Set(resolvedRows.map((r) => r.member_id))];
    const db = serviceClient();
    const { data: memberRows, error: memberError } = await db
      .from('members')
      .select('id, first_name, last_name, deleted_at')
      .eq('tenant_id', tenantId)
      .in('id', memberIds);
    if (memberError) throw memberError;

    const nameMap = new Map<string, string>();
    for (const m of (memberRows ?? []) as { id: string; first_name: string; last_name: string }[]) {
      nameMap.set(m.id, `${m.first_name} ${m.last_name}`.trim());
    }
    // FP-328: removed members are anonymous shells ("Deactivated User" / "Self-deleted User"); they get no
    // row in the Member list. Group and Community totals below are not touched by this.
    const removedIds = removedMemberIds((memberRows ?? []) as { id: string; deleted_at: string | null }[]);

    const byMember = new Map<string, { present: number; absent: number }>();
    for (const r of resolvedRows) {
      let c = byMember.get(r.member_id);
      if (!c) {
        c = { present: 0, absent: 0 };
        byMember.set(r.member_id, c);
      }
      if (r.attendance_status === 'ATTENDED') c.present += 1;
      else c.absent += 1;
    }

    return dropRemovedMemberRows(
      [...byMember.entries()].map(([memberId, c]) => ({
        key: memberId,
        label: nameMap.get(memberId) ?? '',
        present: c.present,
        absent: c.absent,
        percent: roundToOneDecimal(c.present, c.absent),
      })),
      removedIds
    );
  }

  if (filters.granularity === 'GROUP') {
    const groups = filters.groups ?? [];
    const rows: AttendancePercentageRow[] = [];

    for (const group of groups) {
      const groupMembers = await getGroupMembers(group.id, tenantId);
      const groupMemberIds = new Set(groupMembers.map((m) => (m as unknown as { id: string }).id));

      let present = 0;
      let absent = 0;
      for (const r of resolvedRows) {
        if (!groupMemberIds.has(r.member_id)) continue;
        if (r.attendance_status === 'ATTENDED') present += 1;
        else absent += 1;
      }

      rows.push({
        key: group.id,
        label: group.name,
        present,
        absent,
        percent: roundToOneDecimal(present, absent),
      });
    }

    return rows;
  }

  // COMMUNITY
  let present = 0;
  let absent = 0;
  for (const r of resolvedRows) {
    if (r.attendance_status === 'ATTENDED') present += 1;
    else absent += 1;
  }

  return [{
    key: 'community',
    label: filters.communityName ?? 'Community',
    present,
    absent,
    percent: roundToOneDecimal(present, absent),
  }];
}

// FP-321: active (not soft-deleted) members of the tenant with a display label, for the Attendance %
// "no data" list. memberIds null means every active member (Admin-tier); an array limits the list
// to those ids (Leader-tier scope); an empty array returns [] without a query.
export async function listActiveMemberLabels(
  tenantId: string,
  memberIds: string[] | null
): Promise<{ id: string; label: string }[]> {
  if (memberIds !== null && memberIds.length === 0) return [];

  const db = serviceClient();
  const PAGE = 1000;
  const out: { id: string; label: string }[] = [];
  for (let from = 0; ; from += PAGE) {
    let q = db
      .from('members')
      .select('id, first_name, last_name')
      .eq('tenant_id', tenantId)
      .is('deleted_at', null)
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1);
    if (memberIds !== null) q = q.in('id', memberIds);
    const { data, error } = await q;
    if (error) throw error;
    const page = (data ?? []) as { id: string; first_name: string | null; last_name: string | null }[];
    for (const m of page) out.push({ id: m.id, label: memberDisplayName(m) });
    if (page.length < PAGE) break;
  }
  return out;
}

// FP-322: the absences behind one member's Absent number on the Attendance % report, with date,
// event name and reason. Built on getEligibleAttendanceRows (the same function the percentage uses),
// so the list always has exactly as many items as the Absent figure for the same member and filters.
// Reasons are personal text: read here for display only; nothing in this function writes or logs them.
export interface AbsenceDetailsFilters {
  memberId: string;
  dateFrom: string;
  dateTo: string;
  eventTypeIds?: string[];
}

// FP-329: paging and chunking helpers shared by the absence-reason reads below.
const REASON_PAGE = 1000; // the API caps one response at 1000 rows (supabase/config.toml max_rows)
const REASON_CHUNK = 200; // keeps .in() lists short enough for the request URL

async function readAllPages<T>(
  build: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: unknown }>
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += REASON_PAGE) {
    const { data, error } = await build(from, from + REASON_PAGE - 1);
    if (error) throw error;
    const page = (data ?? []) as T[];
    out.push(...page);
    if (page.length < REASON_PAGE) break;
  }
  return out;
}

function chunkList<T>(items: T[]): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += REASON_CHUNK) chunks.push(items.slice(i, i + REASON_CHUNK));
  return chunks;
}

interface AbsenceSlot {
  event_id: string;
  member_id: string;
  derived: boolean;
}

// FP-329: resolves the reason of each absent slot, keyed "<event_id>:<member_id>". One shared lookup for the
// FP-322 card, the Attendance % CSV and the Attendance Detail CSV, so all three apply resolveAbsenceReason the
// same way. Batched (no per-member loop), every read paged and every .in() list chunked, every read filtered by
// tenant. Reasons are personal text: read for display/export only; nothing here writes or logs them.
async function resolveReasonsForSlots(
  tenantId: string,
  slots: AbsenceSlot[]
): Promise<Map<string, { reason: string | null; source: AbsenceReasonSource | null }>> {
  const out = new Map<string, { reason: string | null; source: AbsenceReasonSource | null }>();
  if (slots.length === 0) return out;
  const db = serviceClient();
  const keyOf = (eventId: string, memberId: string) => `${eventId}:${memberId}`;

  // Recorded absences only: a derived one has no attendance row and no self-report to read.
  const recorded = slots.filter((s) => !s.derived);
  const wanted = new Set(recorded.map((s) => keyOf(s.event_id, s.member_id)));
  const recordedEventIds = [...new Set(recorded.map((s) => s.event_id))];
  const recordedMemberIds = [...new Set(recorded.map((s) => s.member_id))];

  const attendanceBySlot = new Map<string, { confirmation_type: string | null; leader_note: string | null; self_report_id: string | null }>();
  for (const eventIds of chunkList(recordedEventIds)) {
    for (const memberIds of chunkList(recordedMemberIds)) {
      const rows = await readAllPages<{
        event_id: string; member_id: string; confirmation_type: string | null; leader_note: string | null; self_report_id: string | null;
      }>((from, to) =>
        db.from('attendance').select('event_id, member_id, confirmation_type, leader_note, self_report_id')
          .eq('tenant_id', tenantId).in('event_id', eventIds).in('member_id', memberIds)
          .order('id', { ascending: true }).range(from, to)
      );
      for (const a of rows) {
        const key = keyOf(a.event_id, a.member_id);
        if (wanted.has(key)) attendanceBySlot.set(key, a);
      }
    }
  }

  const selfReportIds = [...new Set(
    [...attendanceBySlot.values()].map((a) => a.self_report_id).filter((id): id is string => !!id)
  )];
  const selfReportReason = new Map<string, string | null>();
  for (const ids of chunkList(selfReportIds)) {
    const rows = await readAllPages<{ id: string; reason: string | null }>((from, to) =>
      db.from('member_attendance_reports').select('id, reason').eq('tenant_id', tenantId).in('id', ids)
        .order('id', { ascending: true }).range(from, to)
    );
    for (const r of rows) selfReportReason.set(r.id, r.reason);
  }

  for (const slot of slots) {
    const key = keyOf(slot.event_id, slot.member_id);
    const a = attendanceBySlot.get(key);
    const { reason, source } = resolveAbsenceReason({
      derived: slot.derived,
      confirmation_type: a?.confirmation_type ?? null,
      leader_note: a?.leader_note ?? null,
      self_report_reason: a?.self_report_id ? (selfReportReason.get(a.self_report_id) ?? null) : null,
    });
    out.set(key, { reason, source });
  }
  return out;
}

async function readEventNames(tenantId: string, eventIds: string[]): Promise<Map<string, string>> {
  const db = serviceClient();
  const names = new Map<string, string>();
  for (const ids of chunkList(eventIds)) {
    const rows = await readAllPages<{ id: string; name: string }>((from, to) =>
      db.from('events').select('id, name').eq('tenant_id', tenantId).in('id', ids)
        .order('id', { ascending: true }).range(from, to)
    );
    for (const e of rows) names.set(e.id, e.name);
  }
  return names;
}

export async function getAbsenceDetails(
  tenantId: string,
  filters: AbsenceDetailsFilters
): Promise<AbsenceItem[]> {
  const eligible = await getEligibleAttendanceRows(tenantId, {
    eventTypeIds: filters.eventTypeIds,
    dateFrom: filters.dateFrom,
    dateTo: filters.dateTo,
    memberIdFilter: [filters.memberId],
  });
  const absences = eligible.filter((r) => r.attendance_status === 'DID_NOT_ATTEND');
  if (absences.length === 0) return [];

  const eventNames = await readEventNames(tenantId, [...new Set(absences.map((r) => r.event_id))]);
  const reasons = await resolveReasonsForSlots(
    tenantId,
    absences.map((r) => ({ event_id: r.event_id, member_id: r.member_id, derived: r.derived_absence === true }))
  );

  const items: AbsenceItem[] = absences.map((r) => {
    const { reason, source } = reasons.get(`${r.event_id}:${r.member_id}`) ?? { reason: null, source: null };
    return {
      event_id: r.event_id,
      event_name: eventNames.get(r.event_id) ?? '',
      start_datetime: r.start_datetime,
      reason,
      reason_source: source,
    };
  });
  return sortNewestFirst(items);
}

// FP-329: the absences of many members at once, for the Attendance % CSV (Member granularity). Built on
// getEligibleAttendanceRows with the same date and event-type filters as the percentage, so each member's list
// has exactly as many entries as that member's Absent number. Members go through in chunks of 200 (a few reads
// in total, never one per member). Newest first. A member with no absences is absent from the map.
export interface AbsenceExportItem {
  event_name: string;
  start_datetime: string;
  reason: string | null;
}

export async function getAbsenceDetailsForMembers(
  tenantId: string,
  filters: { memberIds: string[]; dateFrom: string; dateTo: string; eventTypeIds?: string[] }
): Promise<Map<string, AbsenceExportItem[]>> {
  const result = new Map<string, AbsenceExportItem[]>();
  for (const ids of chunkList([...new Set(filters.memberIds)])) {
    const eligible = await getEligibleAttendanceRows(tenantId, {
      eventTypeIds: filters.eventTypeIds,
      dateFrom: filters.dateFrom,
      dateTo: filters.dateTo,
      memberIdFilter: ids,
    });
    const absences = eligible.filter((r) => r.attendance_status === 'DID_NOT_ATTEND');
    if (absences.length === 0) continue;
    const eventNames = await readEventNames(tenantId, [...new Set(absences.map((r) => r.event_id))]);
    const reasons = await resolveReasonsForSlots(
      tenantId,
      absences.map((r) => ({ event_id: r.event_id, member_id: r.member_id, derived: r.derived_absence === true }))
    );
    for (const r of absences) {
      const list = result.get(r.member_id) ?? [];
      list.push({
        event_name: eventNames.get(r.event_id) ?? '',
        start_datetime: r.start_datetime,
        reason: reasons.get(`${r.event_id}:${r.member_id}`)?.reason ?? null,
      });
      result.set(r.member_id, list);
    }
  }
  for (const [id, list] of result) result.set(id, sortNewestFirst(list));
  return result;
}

// ── DIP-FP-182-web: mobile Dashboard tab ─────────────────────────────────
//
// Visibility is Admin-tier vs. everyone-else, not Admin/Leader/Member —
// "invited to an event" (event_attendees) is a personal fact, not something
// Leader-tier inherently has more of. getVisibleEventIds() mirrors
// resolveMemberIdFilter()'s null = "unrestricted" / array = "intersect with
// this" convention, keyed on event_id membership instead of member_id
// membership.

// null for Admin-tier (unrestricted); otherwise the caller's own
// event_attendees.event_id list — the same "invited to" pattern
// events/service.ts's listEventsForMember() already uses for the mobile "My
// Events" tab.
export async function getVisibleEventIds(tenantId: string, memberId: string, role: Role): Promise<string[] | null> {
  if (isAdminTier(role)) return null;

  const db = serviceClient();
  const { data, error } = await db
    .from('event_attendees')
    .select('event_id')
    .eq('tenant_id', tenantId)
    .eq('member_id', memberId);

  if (error) throw error;
  return [...new Set((data ?? []).map((r: { event_id: string }) => r.event_id))];
}

export interface DashboardEventType {
  id: string;
  name: string;
}

// Admin-tier: every active event type tenant-wide. Everyone else: only
// types with at least one event in the caller's visible-event-id set —
// avoids a dropdown entry with nothing selectable behind it.
export async function getDashboardEventTypes(
  tenantId: string, memberId: string, role: Role
): Promise<DashboardEventType[]> {
  const db = serviceClient();

  if (isAdminTier(role)) {
    const { data, error } = await db
      .from('event_types')
      .select('id, name')
      .eq('tenant_id', tenantId)
      .is('deleted_at', null)
      .order('name', { ascending: true });
    if (error) throw error;
    return (data ?? []) as DashboardEventType[];
  }

  const visibleEventIds = await getVisibleEventIds(tenantId, memberId, role);
  if (!visibleEventIds || visibleEventIds.length === 0) return [];

  const { data: eventRows, error: eventError } = await db
    .from('events')
    .select('event_type_id')
    .eq('tenant_id', tenantId)
    .in('id', visibleEventIds);
  if (eventError) throw eventError;

  const typeIds = [...new Set((eventRows ?? []).map((r: { event_type_id: string }) => r.event_type_id))];
  if (typeIds.length === 0) return [];

  const { data: typeRows, error: typeError } = await db
    .from('event_types')
    .select('id, name')
    .eq('tenant_id', tenantId)
    .is('deleted_at', null)
    .in('id', typeIds)
    .order('name', { ascending: true });
  if (typeError) throw typeError;
  return (typeRows ?? []) as DashboardEventType[];
}

export interface DashboardEventOption {
  id: string;
  name: string;
  start_datetime: string;
}

// Every event of the given type, current calendar year, already started
// (start_datetime <= now — "all [X] of the current year", generalized off
// the original story's literal wording), intersected with visibility for
// non-Admin, most recent first.
export async function getDashboardEventsForType(
  tenantId: string, memberId: string, role: Role, eventTypeId: string
): Promise<DashboardEventOption[]> {
  const visibleEventIds = await getVisibleEventIds(tenantId, memberId, role);
  if (visibleEventIds !== null && visibleEventIds.length === 0) return [];

  const now = new Date();
  const yearStart = new Date(Date.UTC(now.getFullYear(), 0, 1)).toISOString();

  const db = serviceClient();
  let q = db
    .from('events')
    .select('id, name, start_datetime')
    .eq('tenant_id', tenantId)
    .eq('event_type_id', eventTypeId)
    .gte('start_datetime', yearStart)
    .lte('start_datetime', now.toISOString())
    .order('start_datetime', { ascending: false });

  if (visibleEventIds !== null) q = q.in('id', visibleEventIds);

  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as DashboardEventOption[];
}

export interface DefaultDashboardEvent {
  event_type: { id: string; name: string };
  event: DashboardEventOption;
}

// The single most recent already-held event across every type, intersected
// with visibility — no year restriction (unlike getDashboardEventsForType;
// Joseph's own wording for the default was "the latest event the user is
// allowed to see," with no year qualifier). Backs the landing state before
// any manual type/event selection.
export async function getDefaultDashboardEvent(
  tenantId: string, memberId: string, role: Role
): Promise<DefaultDashboardEvent | null> {
  const visibleEventIds = await getVisibleEventIds(tenantId, memberId, role);
  if (visibleEventIds !== null && visibleEventIds.length === 0) return null;

  const db = serviceClient();
  let q = db
    .from('events')
    .select('id, name, start_datetime, event_type_id, event_types(id, name)')
    .eq('tenant_id', tenantId)
    .lte('start_datetime', new Date().toISOString())
    .order('start_datetime', { ascending: false })
    .limit(1);

  if (visibleEventIds !== null) q = q.in('id', visibleEventIds);

  const { data, error } = await q;
  if (error) throw error;
  if (!data || data.length === 0) return null;

  const row = data[0] as {
    id: string; name: string; start_datetime: string; event_type_id: string;
    event_types: { id: string; name: string } | { id: string; name: string }[] | null;
  };
  const eventType = Array.isArray(row.event_types) ? row.event_types[0] : row.event_types;

  return {
    event_type: { id: eventType?.id ?? row.event_type_id, name: eventType?.name ?? '' },
    event: { id: row.id, name: row.name, start_datetime: row.start_datetime },
  };
}

export interface DashboardStatsResult {
  attendance?: {
    expected_count: number;
    attended_count: number;
    did_not_attend_count: number;
    did_not_self_report_count: number;
    percent: number | null;
  };
  rsvp?: { yes_count: number; no_count: number; tentative_count: number; no_response_count: number };
  rating?: {
    average: number | null;
    rounded: number | null;
    rating_count: number;
    breakdown: { star: number; count: number }[];
    // Default: { star_rating, feedback } only. FP-333: for Admin tier asking for hidden
    // comments, every entry is { id, star_rating, feedback, hidden }.
    feedback: (
      | { star_rating: number | null; feedback: string }
      | { id: string; star_rating: number | null; feedback: string; hidden: boolean }
    )[];
  };
  // DIP-FP-197-web: Announcement-type events have no attendance/rsvp/rating
  // data (FP-191's design routes them through announcement_acknowledgements
  // instead) — present only for Announcement events, mirroring
  // getAnnouncementRoster()'s event_attendees + announcement_acknowledgements
  // join, aggregated to counts instead of a per-member roster.
  announcement?: {
    acknowledged_count: number;
    not_acknowledged_count: number;
    total_count: number;
    percent: number | null;
  };
}

// Scoped to a single event_id — once resolved, the three-card computation
// doesn't need to know or care what event type it is; only the dropdown-
// listing and default-resolution functions above are type/visibility-aware.
//
// Feedback anonymization (FP-257): ratings and feedback are read from event_feedback,
// a table that holds only id, tenant_id, event_id, star_rating and feedback — no author,
// no report id, no time. The feedback list is shuffled before it is sorted by rating, so the
// order never reflects submission order either.
//
// FP-333: the query now also selects id and is_hidden. The id is returned ONLY to an
// Admin-tier caller who asks for hidden comments (options.includeHidden), so an Admin can
// hide one; ids are random UUIDs and are never revealed to anyone else. Hidden comments are
// left out of the default list but still count in average, rounded, rating_count and breakdown.
//
// Round-half-up via Math.round() for rating.rounded, matching the
// convention used elsewhere in this file.
export async function getDashboardStats(
  tenantId: string, memberId: string, role: Role, eventId: string,
  options?: { includeHidden?: boolean }
): Promise<DashboardStatsResult> {
  const db = serviceClient();

  const { data: eventRow, error: eventError } = await db
    .from('events')
    .select('id, feedback_enabled, event_types(system_key)')
    .eq('id', eventId)
    .eq('tenant_id', tenantId)
    .maybeSingle();
  if (eventError) throw eventError;
  if (!eventRow) {
    const err = new Error('Event not found for this tenant') as Error & { code: string };
    err.code = 'NOT_FOUND_IN_TENANT';
    throw err;
  }

  // DIP-FP-197-web: same event_types.system_key === 'ANNOUNCEMENT' check
  // insert_event_with_audit()'s v_is_announcement uses server-side — reused
  // here for the branch decision below.
  const eventTypeRow = eventRow as { id: string; event_types: { system_key: string | null } | { system_key: string | null }[] | null };
  const eventTypeJoin = Array.isArray(eventTypeRow.event_types) ? eventTypeRow.event_types[0] : eventTypeRow.event_types;
  const isAnnouncement = eventTypeJoin?.system_key === 'ANNOUNCEMENT';

  if (!isAdminTier(role)) {
    const { data: attendeeRow, error: attendeeError } = await db
      .from('event_attendees')
      .select('id')
      .eq('event_id', eventId)
      .eq('member_id', memberId)
      .eq('tenant_id', tenantId)
      .maybeSingle();
    if (attendeeError) throw attendeeError;
    if (!attendeeRow) {
      const err = new Error('You are not invited to this event') as Error & { code: string };
      err.code = 'FORBIDDEN_SCOPE';
      throw err;
    }
  }

  // DIP-FP-197-web: Announcement events skip the attendance/rsvp/rating
  // queries entirely (both are always empty for them, per FP-191's design —
  // acknowledgement is a genuinely separate mechanism, never a write to
  // attendance/rsvps) and return early with the acknowledgement summary
  // instead, mirroring getAnnouncementRoster()'s exact event_attendees +
  // announcement_acknowledgements join, aggregated to counts.
  if (isAnnouncement) {
    const { data: announcementAttendeeRows, error: announcementAttendeeError } = await db
      .from('event_attendees')
      .select('member_id')
      .eq('event_id', eventId)
      .eq('tenant_id', tenantId);
    if (announcementAttendeeError) throw announcementAttendeeError;
    const targetedMemberIds = (announcementAttendeeRows ?? []).map((r: { member_id: string }) => r.member_id);

    const { data: ackRows, error: ackError } = await db
      .from('announcement_acknowledgements')
      .select('member_id, acknowledged_at')
      .eq('event_id', eventId)
      .eq('tenant_id', tenantId);
    if (ackError) throw ackError;
    const ackByMember = new Map(
      (ackRows ?? []).map((a: { member_id: string; acknowledged_at: string }) => [a.member_id, a.acknowledged_at])
    );

    const acknowledgedCount = targetedMemberIds.filter((id) => ackByMember.has(id)).length;
    const totalCount = targetedMemberIds.length;
    const notAcknowledgedCount = totalCount - acknowledgedCount;

    return {
      announcement: {
        acknowledged_count: acknowledgedCount,
        not_acknowledged_count: notAcknowledgedCount,
        total_count: totalCount,
        percent: roundToOneDecimal(acknowledgedCount, notAcknowledgedCount),
      },
    };
  }

  // Card 1: attendance — expected_count from the roster; attended_count/
  // did_not_attend_count from attendance.attendance_status;
  // did_not_self_report_count is every roster member with no attendance row
  // at all yet (attended or not) — DIP-FP-182-web-adj-1's addition of the two
  // missing buckets.
  const { data: attendeeRows, error: attendeeCountError } = await db
    .from('event_attendees')
    .select('member_id')
    .eq('event_id', eventId)
    .eq('tenant_id', tenantId);
  if (attendeeCountError) throw attendeeCountError;
  const rosterMemberIds = (attendeeRows ?? []).map((r: { member_id: string }) => r.member_id);
  const expectedCount = rosterMemberIds.length;

  const { data: attendanceRows, error: attendanceError } = await db
    .from('attendance')
    .select('member_id, attendance_status')
    .eq('event_id', eventId)
    .eq('tenant_id', tenantId);
  if (attendanceError) throw attendanceError;
  const typedAttendanceRows = (attendanceRows ?? []) as { member_id: string; attendance_status: string }[];
  const attendedCount = typedAttendanceRows.filter((r) => r.attendance_status === 'ATTENDED').length;
  const didNotAttendCount = typedAttendanceRows.filter((r) => r.attendance_status === 'DID_NOT_ATTEND').length;
  const respondedMemberIds = new Set(typedAttendanceRows.map((r) => r.member_id));
  const didNotSelfReportCount = rosterMemberIds.filter((id) => !respondedMemberIds.has(id)).length;

  // Card 2: RSVP — per-attendee join (not a subtraction), mirroring
  // getRsvpReportSummary()'s existing map+loop pattern exactly.
  // rsvps/attendance are "keyed independently" of event_attendees (per
  // 20260719000050_resync_event_attendees_on_target_edit.sql's own comment)
  // — a member removed from the roster during a resync keeps their old rsvp
  // row, which a subtraction-based count can't account for. Driving the
  // loop off the roster (not off the rsvps rows) means a stale rsvp for a
  // member no longer on the roster is simply never visited.
  const { data: rsvpRows, error: rsvpError } = await db
    .from('rsvps')
    .select('member_id, rsvp_status')
    .eq('event_id', eventId)
    .eq('tenant_id', tenantId);
  if (rsvpError) throw rsvpError;

  const rsvpByMember = new Map<string, string>();
  for (const r of (rsvpRows ?? []) as { member_id: string; rsvp_status: string }[]) {
    rsvpByMember.set(r.member_id, r.rsvp_status);
  }

  let yesCount = 0, noCount = 0, tentativeCount = 0, noResponseCount = 0;
  for (const id of rosterMemberIds) {
    const status = rsvpByMember.get(id);
    if (status === 'YES') yesCount += 1;
    else if (status === 'NO') noCount += 1;
    else if (status === 'TENTATIVE') tentativeCount += 1;
    else noResponseCount += 1;
  }

  // FP-335: when the effective feedback setting is off (community off or this event off), the
  // rating key is left out entirely, the same shape an Announcement gets. Nothing is deleted:
  // the stored feedback returns to the Board when feedback is turned back on. The community
  // value is read only for events whose own switch is on.
  const eventFeedbackEnabled = (eventRow as { feedback_enabled?: boolean | null }).feedback_enabled ?? true;
  const feedbackOn = eventFeedbackEnabled && (await getTenantFeedbackEnabled(tenantId));

  // Card 3: rating + feedback — anonymized (see doc comment above). Reads
  // event_feedback: id, star_rating, feedback, is_hidden — no member, no join.
  // average is the raw mean; rounded is Math.round(average) —
  // split so mobile can choose which to display, per DIP-FP-182-web-adj-1.
  const { data: ratingRows, error: ratingError } = feedbackOn
    ? await db
        .from('event_feedback')
        .select('id, star_rating, feedback, is_hidden')
        .eq('event_id', eventId)
        .eq('tenant_id', tenantId)
    : { data: [], error: null };
  if (ratingError) throw ratingError;

  const typedRatingRows = (ratingRows ?? []) as {
    id: string; star_rating: number | null; feedback: string | null; is_hidden: boolean;
  }[];
  // FP-333: the numbers below use ALL rows, hidden or not.
  const ratings = typedRatingRows.map((r) => r.star_rating).filter((r): r is number => r !== null);
  const averageRating = ratings.length > 0
    ? ratings.reduce((sum, r) => sum + r, 0) / ratings.length
    : null;
  const roundedRating = averageRating !== null ? Math.round(averageRating) : null;
  // DIP-FP-182-web-adj-2: count-by-value over the same `ratings` array
  // already computed above — no new query. All five star values always
  // present, 5 down to 1, even at count 0 (needed for the bar-graph's
  // fixed five-row scale, not just the stars that got at least one rating).
  const breakdown = [5, 4, 3, 2, 1].map((star) => ({
    star,
    count: ratings.filter((r) => r === star).length,
  }));
  // Only an Admin-tier caller who asks gets hidden comments and ids; everyone else gets the
  // default shape. Ordering is the unchanged shuffle-then-rating sort — never by id.
  const withIds = options?.includeHidden === true && isAdminTier(role);
  const commentRows = typedRatingRows.filter(
    (r): r is typeof r & { feedback: string } => !!r.feedback && r.feedback.trim().length > 0,
  );
  const feedback = withIds
    ? orderAnonymousFeedback(
        commentRows.map((r) => ({ id: r.id, star_rating: r.star_rating, feedback: r.feedback, hidden: r.is_hidden })),
      )
    : orderAnonymousFeedback(
        commentRows
          .filter((r) => !r.is_hidden)
          .map((r) => ({ star_rating: r.star_rating, feedback: r.feedback })),
      );

  return {
    attendance: {
      expected_count: expectedCount,
      attended_count: attendedCount,
      did_not_attend_count: didNotAttendCount,
      did_not_self_report_count: didNotSelfReportCount,
      percent: roundToOneDecimal(attendedCount, expectedCount - attendedCount),
    },
    rsvp: {
      yes_count: yesCount,
      no_count: noCount,
      tentative_count: tentativeCount,
      no_response_count: noResponseCount,
    },
    ...(feedbackOn
      ? {
          rating: {
            average: averageRating,
            rounded: roundedRating,
            rating_count: ratings.length,
            breakdown,
            feedback,
          },
        }
      : {}),
  };
}
