'use client';

import { useRef, useState } from 'react';
import RsvpReportBrowser from './RsvpReportBrowser';
import {
  AttendanceDetailReport,
  AttendanceMatrixReport,
  AttendancePercentageReport,
} from './AttendanceReportBrowser';
import { buildCsv } from '@/src/features/reports/csv';
import { exportFileName, type ExportPayload, type ReportKey } from '@/src/features/reports/reportExport';
import { formatIsoDateInTimeZone } from '@/src/lib/dateFormat';

interface Option {
  id: string;
  name: string;
}

interface EventOption {
  id: string;
  name: string;
  start_datetime: string;
}

interface MemberOption {
  id: string;
  first_name: string | null;
  last_name: string | null;
}

interface Props {
  events: EventOption[];
  groups: Option[];
  members: MemberOption[];
  eventTypes: Option[];
  timeZone: string;
  token: string;
  initialReport: ReportKey;
}

const selectClass =
  'rounded-lg border border-zinc-200 px-3 py-2 text-sm outline-none focus:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:border-zinc-500';

const EXPORT_ERROR = 'Export could not be recorded, so the file was not downloaded. Try again.';

export default function ReportsBrowser({ events, groups, members, eventTypes, timeZone, token, initialReport }: Props) {
  const [report, setReport] = useState<ReportKey>(initialReport);
  const [payload, setPayload] = useState<ExportPayload | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  // A run that finishes after the user switched reports must not become the pending export.
  const currentReport = useRef<ReportKey>(initialReport);

  function handleReportChange(next: ReportKey) {
    currentReport.current = next;
    setReport(next);
    setPayload(null);
    setExportError(null);
  }

  function handleResult(result: ExportPayload | null) {
    if (result && result.reportKey !== currentReport.current) return;
    setPayload(result);
    setExportError(null);
  }

  async function handleExport() {
    if (!payload || payload.rowCount === 0) return;
    setExporting(true);
    setExportError(null);
    try {
      // The audit entry is written first: if it fails, no file is produced.
      const res = await fetch('/api/reports/export-audit', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          report_key: payload.reportKey,
          format: 'csv',
          row_count: payload.rowCount,
          filters: payload.filters,
        }),
      });
      if (!res.ok) {
        setExportError(EXPORT_ERROR);
        return;
      }

      const blob = new Blob([buildCsv(payload.headers, payload.rows)], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = exportFileName(payload.reportKey, formatIsoDateInTimeZone(new Date().toISOString(), timeZone));
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      setExportError(EXPORT_ERROR);
    } finally {
      setExporting(false);
    }
  }

  const canExport = !!payload && payload.rowCount > 0 && !exporting;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1">
          <label htmlFor="report-select" className="text-xs text-zinc-500">Report</label>
          <select
            id="report-select"
            value={report}
            onChange={(e) => handleReportChange(e.target.value as ReportKey)}
            className={selectClass}
          >
            <optgroup label="RSVP">
              <option value="rsvp">RSVP Report</option>
            </optgroup>
            <optgroup label="Attendance">
              <option value="attendance-detail">Attendance Detail</option>
              <option value="attendance-matrix">Yearly Matrix by Event Type</option>
              <option value="attendance-percentage">Attendance % by Date Range</option>
            </optgroup>
          </select>
        </div>
        <button
          type="button"
          onClick={handleExport}
          disabled={!canExport}
          title={!payload || payload.rowCount === 0 ? 'Run the report first' : undefined}
          className="ml-auto rounded-lg border border-zinc-300 px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          {exporting ? 'Exporting...' : 'Export CSV'}
        </button>
      </div>

      {exportError && (
        <p role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{exportError}</p>
      )}

      {report === 'rsvp' && (
        <RsvpReportBrowser events={events} groups={groups} members={members} token={token} timeZone={timeZone} onResult={handleResult} />
      )}
      {report === 'attendance-detail' && (
        <AttendanceDetailReport events={events} groups={groups} members={members} token={token} timeZone={timeZone} onResult={handleResult} />
      )}
      {report === 'attendance-matrix' && (
        <AttendanceMatrixReport eventTypes={eventTypes} token={token} onResult={handleResult} />
      )}
      {report === 'attendance-percentage' && (
        <AttendancePercentageReport eventTypes={eventTypes} token={token} timeZone={timeZone} onResult={handleResult} />
      )}
    </div>
  );
}
