// FP-334: pure helpers for recording attendance on a member's behalf. No imports, so scripts
// and the client can use them. Body validation and the scope decision live here.

export const ALREADY_RECORDED_MESSAGE = 'Attendance for this event has already been recorded.';
export const REASON_MAX_LENGTH = 1000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type OnBehalfStatus = 'ATTENDED' | 'DID_NOT_ATTEND';

export interface OnBehalfInput {
  eventId: string;
  memberId: string;
  attendanceStatus: OnBehalfStatus;
  reason: string | null;
}

export type ValidationResult = { ok: true; value: OnBehalfInput } | { ok: false; message: string };

/** Validates the POST body. The reason is trimmed; blank becomes null. */
export function validateOnBehalfBody(body: unknown): ValidationResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, message: 'Request body required' };
  const b = body as Record<string, unknown>;
  if (typeof b.event_id !== 'string' || !UUID_RE.test(b.event_id)) return { ok: false, message: 'event_id must be a UUID' };
  if (typeof b.member_id !== 'string' || !UUID_RE.test(b.member_id)) return { ok: false, message: 'member_id must be a UUID' };
  if (b.attendance_status !== 'ATTENDED' && b.attendance_status !== 'DID_NOT_ATTEND') {
    return { ok: false, message: 'attendance_status must be ATTENDED or DID_NOT_ATTEND' };
  }
  let reason: string | null = null;
  if (b.reason !== undefined && b.reason !== null) {
    if (typeof b.reason !== 'string') return { ok: false, message: 'reason must be text' };
    const t = b.reason.trim();
    if (t.length > REASON_MAX_LENGTH) return { ok: false, message: `reason must be ${REASON_MAX_LENGTH} characters or fewer` };
    reason = t === '' ? null : t;
  }
  if (b.attendance_status === 'DID_NOT_ATTEND' && reason === null) {
    return { ok: false, message: 'reason is required when attendance_status is DID_NOT_ATTEND' };
  }
  return { ok: true, value: { eventId: b.event_id, memberId: b.member_id, attendanceStatus: b.attendance_status, reason } };
}

/**
 * May this caller record for this member? A caller can never record themselves. An 'ALL' scope
 * (Admin tier) is otherwise unrestricted; 'ASSIGNED_ONLY' needs the member in the caller's list.
 */
export function decideScope(input: {
  scope: 'ASSIGNED_ONLY' | 'ALL';
  callerId: string;
  memberId: string;
  assignedMemberIds: readonly string[];
}): 'OK' | 'FORBIDDEN_SCOPE' {
  if (input.callerId === input.memberId) return 'FORBIDDEN_SCOPE';
  if (input.scope === 'ALL') return 'OK';
  return input.assignedMemberIds.includes(input.memberId) ? 'OK' : 'FORBIDDEN_SCOPE';
}
