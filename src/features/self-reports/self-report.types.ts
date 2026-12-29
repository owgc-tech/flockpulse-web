export type SelfReportStatus = 'SELF_REPORTED_YES' | 'SELF_REPORTED_NO';
export type ConfirmationStatus = 'PENDING_CONFIRMATION' | 'CONFIRMED' | 'REJECTED' | 'NOT_REQUIRED';

export interface SelfReportRow {
  id: string;
  tenant_id: string;
  event_id: string;
  member_id: string;
  self_report_status: SelfReportStatus;
  reason: string | null;
  // FP-257: feedback and star_rating are no longer on the self-report row — they live in
  // event_feedback, which has no author.
  confirmation_status: ConfirmationStatus;
  submitted_at: string;
  created_at: string;
  updated_at: string;
}

export interface SubmitSelfReportInput {
  eventId: string;
  selfReportStatus: SelfReportStatus;
  reason?: string;
  feedback?: string;
  starRating?: number;
}

// FP-257: feedback and star_rating stay in the response so the phone's contract is unchanged;
// they echo what the member just sent (null for a No) and are never read back from the database.
export interface SelfReportResponse {
  id: string;
  event_id: string;
  member_id: string;
  self_report_status: SelfReportStatus;
  reason: string | null;
  feedback: string | null;
  star_rating: number | null;
  confirmation_status: ConfirmationStatus;
  submitted_at: string;
}

// DIP-FP-191-web: 'self_report' is the original FP-119-web row; 'announcement'
// is an Announcement-type event this member hasn't acknowledged yet — same
// shape, unioned into the same array so mobile's Check-In badge count can
// combine both without a second endpoint.
export type PendingSelfReportKind = 'self_report' | 'announcement';

// DIP-FP-119-web: shape for GET /api/self-reports/pending.
export interface PendingSelfReportRow {
  kind: PendingSelfReportKind;
  event_id: string;
  event_name: string;
  event_start_datetime: string;
  event_end_datetime: string;
  event_location_name: string;
  // FP-335: the EFFECTIVE feedback setting for this event (community on and event on).
  // false means the phone must not show the rating and comment fields. Announcement rows
  // carry false. Additive: an older phone ignores it, and a phone that finds it missing
  // treats it as true.
  feedback_enabled: boolean;
}
