// FP-320: pure builders that turn the rows a report screen loaded into CSV headers and rows.
// Each one mirrors the columns the screen shows, in the same order, as plain text (null becomes an
// empty cell, never "—").
//
// FP-329 (deliberate reversal of the FP-320/FP-322 rule): two member exports now also carry a reason
// column that the screen table does not show: "Absence reasons" (Attendance %, Member) and "Reason"
// (Attendance Detail). Reasons are personal text. They go into the downloaded file only: the audit entry
// written before each export still carries ids, dates and counts, never reason text.
import { formatIsoDateInTimeZone } from '@/src/lib/dateFormat';
import { sortNewestFirst } from './absenceReasons';

export type ReportKey = 'rsvp' | 'attendance-detail' | 'attendance-matrix' | 'attendance-percentage';

export const REPORT_KEYS: ReportKey[] = ['rsvp', 'attendance-detail', 'attendance-matrix', 'attendance-percentage'];

/** The only filter keys an export payload and its audit entry may carry (ids, dates, counts). */
export interface ExportFilters {
  event_id?: string;
  group_id?: string;
  member_id?: string;
  date_from?: string;
  date_to?: string;
  granularity?: 'MEMBER' | 'GROUP' | 'COMMUNITY';
  event_type_ids?: string[];
  max_percent?: number; // FP-321
}

export interface ExportTable {
  headers: string[];
  rows: (string | number | null)[][];
}

/** What a report view hands to the Reports shell after a run. */
export interface ExportPayload extends ExportTable {
  reportKey: ReportKey;
  filters: ExportFilters;
  rowCount: number;
}

export interface RsvpDetailExportRow {
  event_name: string;
  event_start_datetime: string;
  first_name: string;
  last_name: string;
  rsvp_status: 'YES' | 'NO' | 'TENTATIVE' | 'NO_RESPONSE';
  rsvp_reason: string | null;
}

export type AttendanceReportStatus = 'ATTENDED' | 'DID_NOT_ATTEND' | 'PENDING_CONFIRMATION' | 'UNRESPONDED';

export const STATUS_LABEL: Record<AttendanceReportStatus, string> = {
  ATTENDED: 'Attended',
  DID_NOT_ATTEND: 'Did Not Attend',
  PENDING_CONFIRMATION: 'Pending Confirmation',
  UNRESPONDED: 'Unresponded',
};

export interface AttendanceDetailExportRow {
  event_name: string;
  event_start_datetime: string;
  first_name: string;
  last_name: string;
  self_report_status: string | null;
  attendance_status: string | null;
  status: AttendanceReportStatus;
  reason?: string | null; // FP-329: set only on Did Not Attend rows
}

export interface AttendanceMatrixExportResult {
  years: number[];
  rows: {
    first_name: string;
    last_name: string;
    years: { year: number; present: number; absent: number; percent: number | null }[];
  }[];
}

export interface AttendancePercentageExportRow {
  label: string;
  present: number;
  absent: number;
  percent: number | null;
  absences?: AbsenceCellItem[]; // FP-329: Member granularity only
}

export interface AbsenceCellItem {
  event_name: string;
  start_datetime: string;
  reason: string | null;
}

export const NO_REASON_GIVEN = '(no reason given)';
export const ABSENCE_SEPARATOR = ' | ';

/**
 * FP-329: one cell listing a member's absences, newest first: "YYYY-MM-DD Event name: reason", joined with " | ".
 * A recorded absence without reason text reads "(no reason given)". No absences gives an empty cell.
 */
export function formatAbsenceReasonsCell(absences: AbsenceCellItem[] | undefined, timeZone: string): string {
  if (!absences || absences.length === 0) return '';
  return sortNewestFirst(absences)
    .map((a) => `${formatIsoDateInTimeZone(a.start_datetime, timeZone)} ${a.event_name}: ${a.reason ?? NO_REASON_GIVEN}`)
    .join(ABSENCE_SEPARATOR);
}

// Same label the RSVP screen shows.
function rsvpLabel(status: RsvpDetailExportRow['rsvp_status']): string {
  return status === 'NO_RESPONSE' ? 'No Response' : status === 'TENTATIVE' ? 'Tentative' : status;
}

// One decimal as text ("85.0"); a spreadsheet still reads it as a number. No data is an empty cell.
function percentCell(percent: number | null): string {
  return percent === null ? '' : percent.toFixed(1);
}

export function buildRsvpDetailExport(rows: RsvpDetailExportRow[], timeZone: string): ExportTable {
  return {
    headers: ['Event', 'Date', 'Member', 'RSVP', 'Reason'],
    rows: rows.map((r) => [
      r.event_name,
      formatIsoDateInTimeZone(r.event_start_datetime, timeZone),
      `${r.first_name} ${r.last_name}`,
      rsvpLabel(r.rsvp_status),
      r.rsvp_reason ?? '',
    ]),
  };
}

export function buildAttendanceDetailExport(rows: AttendanceDetailExportRow[], timeZone: string): ExportTable {
  return {
    headers: ['Event', 'Date', 'Member', 'Self-Report', 'Official Attendance', 'Status', 'Reason'],
    rows: rows.map((r) => [
      r.event_name,
      formatIsoDateInTimeZone(r.event_start_datetime, timeZone),
      `${r.first_name} ${r.last_name}`,
      r.self_report_status ?? '',
      r.attendance_status ?? '',
      STATUS_LABEL[r.status],
      r.status === 'DID_NOT_ATTEND' ? (r.reason ?? '') : '', // FP-329: blank on every other status
    ]),
  };
}

export function buildAttendanceMatrixExport(result: AttendanceMatrixExportResult): ExportTable {
  return {
    headers: ['Member', ...result.years.flatMap((y) => [`${y} Present`, `${y} Absent`, `${y} %`])],
    rows: result.rows.map((r) => [
      `${r.first_name} ${r.last_name}`,
      ...r.years.flatMap((c) => [c.present, c.absent, percentCell(c.percent)]),
    ]),
  };
}

export function buildAttendancePercentageExport(
  rows: AttendancePercentageExportRow[],
  granularity: 'MEMBER' | 'GROUP' | 'COMMUNITY',
  timeZone: string,
): ExportTable {
  const first = granularity === 'MEMBER' ? 'Member' : granularity === 'GROUP' ? 'Group' : 'Community';
  // FP-329: Member granularity only gets the last column; Group and Community stay exactly as they were.
  if (granularity === 'MEMBER') {
    return {
      headers: [first, 'Present', 'Absent', 'Percent', 'Absence reasons'],
      rows: rows.map((r) => [r.label, r.present, r.absent, percentCell(r.percent), formatAbsenceReasonsCell(r.absences, timeZone)]),
    };
  }
  return {
    headers: [first, 'Present', 'Absent', 'Percent'],
    rows: rows.map((r) => [r.label, r.present, r.absent, percentCell(r.percent)]),
  };
}

export function exportFileName(reportKey: ReportKey, isoDate: string): string {
  return `flockpulse-${reportKey}-${isoDate}.csv`;
}
