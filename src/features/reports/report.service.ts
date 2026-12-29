import { isExactlyLeaderTier, type Role } from '@/src/lib/auth/middleware';
import { getAssignedMemberIds } from '@/src/features/confirmations/confirmation.repository';
import {
  getRsvpReport as getRsvpReportRepo,
  getRsvpReportSummary as getRsvpReportSummaryRepo,
  getAttendanceReport as getAttendanceReportRepo,
  getAttendanceMatrixByEventType as getAttendanceMatrixByEventTypeRepo,
  getAttendancePercentage as getAttendancePercentageRepo,
  listActiveMemberLabels as listActiveMemberLabelsRepo,
  getAbsenceDetails as getAbsenceDetailsRepo,
  getAbsenceDetailsForMembers as getAbsenceDetailsForMembersRepo,
  type AbsenceExportItem,
  getDashboardEventTypes as getDashboardEventTypesRepo,
  getDashboardEventsForType as getDashboardEventsForTypeRepo,
  getDefaultDashboardEvent as getDefaultDashboardEventRepo,
  getDashboardStats as getDashboardStatsRepo,
  type RsvpReportFilters,
  type AttendanceReportFilters,
  type AttendanceMatrixFilters,
  type AttendancePercentageFilters,
  type RsvpReportRow,
  type RsvpReportSummaryRow,
  type AttendanceReportRow,
  type AttendanceMatrixResult,
  type AttendancePercentageRow,
  type DashboardEventType,
  type DashboardEventOption,
  type DefaultDashboardEvent,
  type DashboardStatsResult,
} from './report.repository';
import type { AbsenceItem } from './absenceReasons';
import {
  computeNoDataMembers,
  filterAtOrBelow,
  type AttendancePercentageMeta,
} from './attendanceThreshold';

function serviceError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

// ADMIN-tier sees all tenant members; LEADER-tier sees only assigned members.
// Rank-based (isExactlyLeaderTier), not a literal `role === 'LEADER'` — see
// 20260715000038_expand_role_model.sql's note on PASTORAL_LEADER falling
// through to the unscoped branch if a literal comparison were used here.
async function resolveLeaderScope(tenantId: string, callerId: string, callerRole: Role): Promise<string[] | null> {
  if (isExactlyLeaderTier(callerRole)) {
    return getAssignedMemberIds(tenantId, callerId);
  }
  return null;
}

export async function getRsvpReport(
  tenantId: string,
  callerId: string,
  callerRole: Role,
  filters: Omit<RsvpReportFilters, 'leaderScopedMemberIds'>
): Promise<RsvpReportRow[]> {
  const leaderScopedMemberIds = await resolveLeaderScope(tenantId, callerId, callerRole);
  return getRsvpReportRepo(tenantId, { ...filters, leaderScopedMemberIds });
}

export async function getRsvpReportSummary(
  tenantId: string,
  callerId: string,
  callerRole: Role,
  filters: Omit<RsvpReportFilters, 'leaderScopedMemberIds'>
): Promise<RsvpReportSummaryRow[]> {
  const leaderScopedMemberIds = await resolveLeaderScope(tenantId, callerId, callerRole);
  return getRsvpReportSummaryRepo(tenantId, { ...filters, leaderScopedMemberIds });
}

export async function getAttendanceReport(
  tenantId: string,
  callerId: string,
  callerRole: Role,
  filters: Omit<AttendanceReportFilters, 'leaderScopedMemberIds'>
): Promise<AttendanceReportRow[]> {
  const leaderScopedMemberIds = await resolveLeaderScope(tenantId, callerId, callerRole);
  return getAttendanceReportRepo(tenantId, { ...filters, leaderScopedMemberIds });
}

// FP-129: same resolveLeaderScope pattern as every other report function —
// a Leader-tier caller's matrix is naturally narrowed to their assigned
// members, no new RBAC mechanism needed.
export async function getAttendanceMatrixByEventType(
  tenantId: string,
  callerId: string,
  callerRole: Role,
  filters: Omit<AttendanceMatrixFilters, 'leaderScopedMemberIds'>
): Promise<AttendanceMatrixResult> {
  const leaderScopedMemberIds = await resolveLeaderScope(tenantId, callerId, callerRole);
  return getAttendanceMatrixByEventTypeRepo(tenantId, { ...filters, leaderScopedMemberIds });
}

// FP-130: MEMBER/GROUP reuse resolveLeaderScope exactly like every other
// report function. COMMUNITY is the one new RBAC branch this DIP needs —
// per FP-130's explicit AC, blocked outright for Leader-tier (a
// leader-scoped "community" number would be misleading), since every other
// report treats Leader-tier as "scoped", never "denied".
export async function getAttendancePercentage(
  tenantId: string,
  callerId: string,
  callerRole: Role,
  filters: Omit<AttendancePercentageFilters, 'leaderScopedMemberIds'>
): Promise<AttendancePercentageRow[]> {
  if (filters.granularity === 'COMMUNITY' && isExactlyLeaderTier(callerRole)) {
    throw serviceError('FORBIDDEN_ROLE', 'COMMUNITY granularity requires ADMIN-tier or higher');
  }

  const leaderScopedMemberIds = await resolveLeaderScope(tenantId, callerId, callerRole);
  return getAttendancePercentageRepo(tenantId, { ...filters, leaderScopedMemberIds });
}

// FP-321: the Attendance % report with an optional "at or below" filter and the "no data" list.
// Calls getAttendancePercentage above unchanged, so Leader scoping and the COMMUNITY + Leader
// FORBIDDEN_ROLE rule stay exactly as they are. Percent math is untouched. meta is null for COMMUNITY.
export async function getAttendancePercentageReport(
  tenantId: string,
  callerId: string,
  callerRole: Role,
  filters: Omit<AttendancePercentageFilters, 'leaderScopedMemberIds'> & { maxPercent?: number }
): Promise<{ rows: (AttendancePercentageRow & { absences?: AbsenceExportItem[] })[]; meta: AttendancePercentageMeta | null }> {
  const { maxPercent, ...baseFilters } = filters;
  const rows = await getAttendancePercentage(tenantId, callerId, callerRole, baseFilters);

  if (baseFilters.granularity === 'COMMUNITY') {
    if (maxPercent !== undefined) {
      throw serviceError('VALIDATION_ERROR', 'max_percent does not apply to COMMUNITY granularity');
    }
    return { rows, meta: null };
  }

  let meta: AttendancePercentageMeta;
  if (baseFilters.granularity === 'MEMBER') {
    // Same scope the percentage itself used: null for Admin-tier, the assigned members for Leader-tier.
    const scope = await resolveLeaderScope(tenantId, callerId, callerRole);
    const scopedMembers = await listActiveMemberLabelsRepo(tenantId, scope);
    const items = computeNoDataMembers(scopedMembers, rows.map((r) => r.key));
    meta = { total_with_data: rows.length, no_data: { kind: 'member', count: items.length, items } };
  } else {
    const items = rows
      .filter((r) => r.percent === null)
      .map((r) => ({ key: r.key, label: r.label }))
      .sort((a, b) => a.label.localeCompare(b.label));
    meta = {
      total_with_data: rows.length - items.length,
      no_data: { kind: 'group', count: items.length, items },
    };
  }

  const shown = maxPercent !== undefined ? filterAtOrBelow(rows, maxPercent) : rows;

  // FP-329: MEMBER only. Each returned row carries its absences (date, event, reason) for the CSV export.
  // Requested only for the rows being returned (already scoped for a Leader); GROUP and COMMUNITY get no new field.
  if (baseFilters.granularity === 'MEMBER') {
    const withAbsences = shown.filter((r) => r.absent > 0).map((r) => r.key);
    const byMember = withAbsences.length > 0
      ? await getAbsenceDetailsForMembersRepo(tenantId, {
          memberIds: withAbsences,
          dateFrom: baseFilters.dateFrom,
          dateTo: baseFilters.dateTo,
          eventTypeIds: baseFilters.eventTypeIds,
        })
      : new Map<string, AbsenceExportItem[]>();
    return { rows: shown.map((r) => ({ ...r, absences: byMember.get(r.key) ?? [] })), meta };
  }

  return { rows: shown, meta };
}

// FP-322: the absences behind one member's Absent number (date, event, reason). Same scope rule as
// every report here: Admin-tier is unrestricted, a Leader may only ask about their assigned members.
export async function getAbsenceDetailsForMember(
  tenantId: string,
  callerId: string,
  callerRole: Role,
  filters: { memberId: string; dateFrom: string; dateTo: string; eventTypeIds?: string[] }
): Promise<AbsenceItem[]> {
  const scope = await resolveLeaderScope(tenantId, callerId, callerRole);
  if (scope !== null && !scope.includes(filters.memberId)) {
    throw serviceError('FORBIDDEN_SCOPE', 'This member is not assigned to you');
  }
  return getAbsenceDetailsRepo(tenantId, filters);
}

// DIP-FP-182-web: mobile Dashboard tab. Thin pass-throughs — no
// resolveLeaderScope() here, since that function answers "which members,"
// not "which events." This story's own visibility split (Admin-tier vs.
// everyone-else, via getVisibleEventIds()) lives entirely in the repository
// layer already, keyed on the caller's own event_attendees rows.

export async function getDashboardEventTypes(
  tenantId: string, callerId: string, callerRole: Role
): Promise<DashboardEventType[]> {
  return getDashboardEventTypesRepo(tenantId, callerId, callerRole);
}

export async function getDashboardEventsForType(
  tenantId: string, callerId: string, callerRole: Role, eventTypeId: string
): Promise<DashboardEventOption[]> {
  return getDashboardEventsForTypeRepo(tenantId, callerId, callerRole, eventTypeId);
}

export async function getDefaultDashboardEvent(
  tenantId: string, callerId: string, callerRole: Role
): Promise<DefaultDashboardEvent | null> {
  return getDefaultDashboardEventRepo(tenantId, callerId, callerRole);
}

export async function getDashboardStats(
  tenantId: string, callerId: string, callerRole: Role, eventId: string,
  options?: { includeHidden?: boolean }
): Promise<DashboardStatsResult> {
  return getDashboardStatsRepo(tenantId, callerId, callerRole, eventId, options);
}
