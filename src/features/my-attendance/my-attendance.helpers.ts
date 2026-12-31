// FP-336: pure, client-safe rules for "My Attendance". No server imports.
//
// The rows follow the same rules as the coordinator's attendance reports (FP-323): only events whose
// effective status is COMPLETED or LOCKED, official attendance first, and "never reported by lock" is
// derived (never stored) through deriveSlotAttendance().

import { deriveSlotAttendance } from '@/src/features/reports/derivedAbsence';
import type { MyAttendanceSource, MyAttendanceStatus } from './my-attendance.types';

export const MY_ATTENDANCE_MONTHS = 12;

/** The same calendar date and time, MY_ATTENDANCE_MONTHS months earlier (UTC). */
export function windowStart(now: Date): Date {
  const d = new Date(now.getTime());
  d.setUTCMonth(d.getUTCMonth() - MY_ATTENDANCE_MONTHS);
  return d;
}

/** How an official attendance row was recorded, as a code the phone turns into words. */
export function sourceForConfirmationType(type: string | null): MyAttendanceSource | null {
  switch (type) {
    case 'leader_confirm':
    case 'leader_reject':
      return 'LEADER_CONFIRMED';
    case 'leader_on_behalf':
      return 'LEADER_RECORDED';
    case 'no_self_report_auto':
      // Written only by submit_self_report_no(): the member reported "No" themselves.
      return 'SELF_REPORTED';
    case 'admin_override':
      return 'ADMIN_RECORDED';
    default:
      return null;
  }
}

export interface DeriveMyAttendanceInput {
  effectiveStatus: string;
  attendance: { attendance_status: 'ATTENDED' | 'DID_NOT_ATTEND'; confirmation_type: string | null } | null;
  selfReport: { self_report_status: string; confirmation_status: string } | null;
}

export function deriveMyAttendanceItem(
  input: DeriveMyAttendanceInput
): { status: MyAttendanceStatus; source: MyAttendanceSource | null } | null {
  const { effectiveStatus, attendance, selfReport } = input;

  // DRAFT, CANCELLED, SCHEDULED and ACTIVE events are not part of the history.
  if (effectiveStatus !== 'COMPLETED' && effectiveStatus !== 'LOCKED') return null;

  // Official attendance is never overridden.
  if (attendance) {
    return {
      status: attendance.attendance_status,
      source: sourceForConfirmationType(attendance.confirmation_type),
    };
  }

  // No attendance row but a self-report: it can only be a "Yes" (a "No" always writes an attendance row).
  // A pending "Yes" is never shown as attended.
  if (selfReport) {
    return effectiveStatus === 'LOCKED'
      ? { status: 'NOT_CONFIRMED', source: 'SELF_REPORTED' }
      : { status: 'PENDING_CONFIRMATION', source: 'SELF_REPORTED' };
  }

  // Nothing reported. The caller is signed in, so they are an active member: isActiveMember is true.
  const derived = deriveSlotAttendance({
    recorded: null,
    isLocked: effectiveStatus === 'LOCKED',
    hasSelfReport: false,
    isActiveMember: true,
  });
  if (derived.status === 'DID_NOT_ATTEND') return { status: 'DID_NOT_ATTEND', source: 'NO_REPORT' };

  // COMPLETED, window still open, nothing reported yet: it is already on the Check-In view.
  return null;
}
