// FP-336: the caller's own attendance, last 12 months. These six keys are the whole item.
// Never add the Leader's note, the member's reason, feedback, rating or who recorded the row.

export type MyAttendanceStatus = 'ATTENDED' | 'DID_NOT_ATTEND' | 'PENDING_CONFIRMATION' | 'NOT_CONFIRMED';

export type MyAttendanceSource =
  | 'LEADER_CONFIRMED'
  | 'LEADER_RECORDED'
  | 'SELF_REPORTED'
  | 'ADMIN_RECORDED'
  | 'NO_REPORT';

export interface MyAttendanceItem {
  event_id: string;
  event_name: string;
  start_datetime: string; // ISO, as stored
  end_datetime: string; // ISO, as stored
  status: MyAttendanceStatus;
  source: MyAttendanceSource | null;
}
