// FP-322: pure, client-safe helpers for the absence card on the Attendance % report. No imports.
//
// Reasons are personal text. They appear on screen (the absence card) and in two CSV exports (FP-329:
// Attendance % Member "Absence reasons", Attendance Detail "Reason"). They are never written to the audit
// log, logs or Jira.

export const NO_REPORT_REASON = 'Did not self-report, therefore no reason';

export type AbsenceReasonSource = 'member' | 'leader' | 'admin' | 'no_report';

export interface AbsenceItem {
  event_id: string;
  event_name: string;
  start_datetime: string;
  reason: string | null;
  reason_source: AbsenceReasonSource | null;
}

/** Trimmed text, or null when blank or the literal '[removed]' (a removed member's redacted text). */
export function normalizeReason(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const text = raw.trim();
  if (text === '' || text === '[removed]') return null;
  return text;
}

export interface ResolveReasonInput {
  derived: boolean;
  confirmation_type: string | null;
  leader_note: string | null;
  self_report_reason: string | null;
}

/**
 * Where the reason of an absence lives:
 * - derived (FP-323): nothing is stored, the fixed "did not self-report" text;
 * - no_self_report_auto: the member's own reason on their self-report;
 * - leader_reject: the leader's note on the attendance row;
 * - admin_override: the admin's note on the attendance row, else the linked self-report's reason.
 */
export function resolveAbsenceReason(input: ResolveReasonInput): {
  reason: string | null;
  source: AbsenceReasonSource | null;
} {
  if (input.derived) return { reason: NO_REPORT_REASON, source: 'no_report' };

  const note = normalizeReason(input.leader_note);
  const memberReason = normalizeReason(input.self_report_reason);

  switch (input.confirmation_type) {
    case 'no_self_report_auto':
      return memberReason ? { reason: memberReason, source: 'member' } : { reason: null, source: null };
    case 'leader_reject':
    case 'leader_on_behalf':
      return note ? { reason: note, source: 'leader' } : { reason: null, source: null };
    case 'admin_override':
      if (note) return { reason: note, source: 'admin' };
      return memberReason ? { reason: memberReason, source: 'member' } : { reason: null, source: null };
    default:
      return { reason: null, source: null };
  }
}

/** Newest first by start_datetime, ties by event name. Returns a new array. */
export function sortNewestFirst<T extends { start_datetime: string; event_name: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    if (a.start_datetime !== b.start_datetime) return a.start_datetime < b.start_datetime ? 1 : -1;
    return a.event_name.localeCompare(b.event_name);
  });
}
