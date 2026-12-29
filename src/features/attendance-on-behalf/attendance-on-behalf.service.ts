import type { Role } from '@/src/lib/auth/middleware';
import { memberScopeFor } from '@/src/features/confirmations/memberScope';
import { decideScope, validateOnBehalfBody } from './attendance-on-behalf.helpers';
import {
  callRecordAttendanceOnBehalf,
  checkBlockedByGuard,
  getAssignedMemberIds,
  getEventEffectiveStatus,
  getEventExistsForTenant,
  getPendingOnBehalf,
  isAnnouncementEvent,
  isExpectedAttendee,
} from './attendance-on-behalf.repository';
import type { OnBehalfResult, PendingOnBehalfRow } from './attendance-on-behalf.types';

// FP-334: a Leader (assigned members) or an Admin-tier user (any member) records attendance for
// a member who cannot self-report. Writes the official attendance row directly; the self-report
// table is not touched. Tenant and actor always come from the token.

function serviceError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

export async function recordAttendanceOnBehalf(
  tenantId: string,
  callerId: string,
  role: Role,
  body: unknown
): Promise<OnBehalfResult> {
  const parsed = validateOnBehalfBody(body);
  if (!parsed.ok) throw serviceError('VALIDATION_ERROR', parsed.message);
  const input = parsed.value;

  if (!(await getEventExistsForTenant(tenantId, input.eventId))) {
    throw serviceError('NOT_FOUND', 'Event not found');
  }

  const scope = memberScopeFor(role);
  const assignedMemberIds = scope === 'ASSIGNED_ONLY' ? await getAssignedMemberIds(tenantId, callerId) : [];
  if (decideScope({ scope, callerId, memberId: input.memberId, assignedMemberIds }) !== 'OK') {
    throw serviceError('FORBIDDEN_SCOPE', 'You cannot record attendance for this member');
  }

  if (!(await isExpectedAttendee(tenantId, input.eventId, input.memberId))) {
    throw serviceError('FORBIDDEN_SCOPE', 'Member is not an expected attendee of this event');
  }

  // Announcements use acknowledgements, not attendance.
  if (await isAnnouncementEvent(tenantId, input.eventId)) {
    throw serviceError('VALIDATION_ERROR', 'Announcements do not use attendance');
  }

  if (await checkBlockedByGuard(input.eventId)) {
    throw serviceError('ATTENDANCE_NOT_OPEN', 'Attendance cannot be recorded for cancelled or locked events');
  }

  const effective = await getEventEffectiveStatus(input.eventId);
  if (effective !== 'COMPLETED') {
    throw serviceError('SELF_REPORT_NOT_OPEN', 'Attendance can only be recorded once the event has ended');
  }

  return callRecordAttendanceOnBehalf(tenantId, callerId, input);
}

export async function listPendingOnBehalf(
  tenantId: string,
  callerId: string,
  role: Role
): Promise<PendingOnBehalfRow[]> {
  return getPendingOnBehalf(tenantId, callerId, memberScopeFor(role) === 'ASSIGNED_ONLY');
}
