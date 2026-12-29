'use client';

import { useEffect, useRef, useState, useTransition, type Dispatch, type SetStateAction } from 'react';
import { createPortal } from 'react-dom';
import { filterByLocalDate } from '@/src/lib/dateFilter';
import { memberDisplayName } from '@/src/features/members/memberDisplay';
import { formatEventDate } from '@/src/lib/dateFormat';
import {
  STATUS_LABEL,
  buildAttendanceDetailExport,
  buildAttendanceMatrixExport,
  buildAttendancePercentageExport,
  type AttendanceReportStatus,
  type ExportPayload,
} from '@/src/features/reports/reportExport';
import { parseMaxPercent, type AttendancePercentageMeta } from '@/src/features/reports/attendanceThreshold';
import type { AbsenceItem } from '@/src/features/reports/absenceReasons';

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

interface EventTypeOption {
  id: string;
  name: string;
}

interface AttendanceReportRow {
  event_id: string;
  event_name: string;
  event_start_datetime: string;
  member_id: string;
  first_name: string;
  last_name: string;
  self_report_status: 'SELF_REPORTED_YES' | 'SELF_REPORTED_NO' | null;
  attendance_status: 'ATTENDED' | 'DID_NOT_ATTEND' | null;
  status: AttendanceReportStatus;
  reason?: string | null; // FP-329: used by the CSV export only, not rendered
}

// FP-129
interface AttendanceMatrixCell {
  year: number;
  present: number;
  absent: number;
  percent: number | null;
}

interface AttendanceMatrixRow {
  member_id: string;
  first_name: string;
  last_name: string;
  years: AttendanceMatrixCell[];
}

interface AttendanceMatrixResult {
  years: number[];
  rows: AttendanceMatrixRow[];
}

// FP-130
type AttendanceGranularity = 'MEMBER' | 'GROUP' | 'COMMUNITY';

interface AttendancePercentageRow {
  key: string;
  label: string;
  present: number;
  absent: number;
  percent: number | null;
  absences?: { event_name: string; start_datetime: string; reason: string | null }[]; // FP-329: CSV only, not rendered
}

// FP-320: each view reports what its last run showed (or null on error) so the Reports shell can
// export exactly that. The dropdown in the shell replaces the old collapsible headings.
interface DetailProps {
  events: EventOption[];
  groups: Option[];
  members: MemberOption[];
  token: string;
  timeZone: string;
  onResult: (payload: ExportPayload | null) => void;
}

interface EventTypeViewProps {
  eventTypes: EventTypeOption[];
  token: string;
  onResult: (payload: ExportPayload | null) => void;
}

const STATUS_CLASS: Record<AttendanceReportStatus, string> = {
  ATTENDED: 'font-medium text-green-600 dark:text-green-400',
  DID_NOT_ATTEND: 'font-medium text-red-600 dark:text-red-400',
  PENDING_CONFIRMATION: 'font-medium text-amber-600 dark:text-amber-400',
  UNRESPONDED: 'text-zinc-400',
};

const inputClass =
  'rounded-lg border border-zinc-200 px-3 py-2 text-sm outline-none focus:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:border-zinc-500';

// Shared between the Matrix (FP-129) and Percentage (FP-130) sections — no
// existing multi-select pattern anywhere in this codebase (every existing
// filter is a single <select>), so this is a plain checkbox list, matching
// the codebase's no-UI-library convention.
function EventTypeCheckboxList({
  eventTypes,
  selected,
  onChange,
}: {
  eventTypes: EventTypeOption[];
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  function toggle(id: string) {
    onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  }

  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-zinc-500">Event Types</span>
      <div className="flex min-w-[12rem] flex-wrap gap-3 rounded-lg border border-zinc-200 px-3 py-2 dark:border-zinc-700">
        {eventTypes.length === 0 && <span className="text-sm text-zinc-400">No event types configured</span>}
        {eventTypes.map((et) => (
          <label key={et.id} className="flex items-center gap-1.5 text-sm text-zinc-700 dark:text-zinc-300">
            <input
              type="checkbox"
              checked={selected.includes(et.id)}
              onChange={() => toggle(et.id)}
              className="rounded border-zinc-300 dark:border-zinc-600"
            />
            {et.name}
          </label>
        ))}
      </div>
    </div>
  );
}

function formatPercent(percent: number | null): string {
  return percent === null ? '—' : `${percent.toFixed(1)}%`;
}

// FP-129: per-member yearly Present/Absent/%Present matrix, filtered by one
// or multiple event types. Additive section below the existing detail
// table — the detail table's per-row shape can't represent this matrix
// shape without contorting one or the other (see DIP's FP-38 extension
// decision).
export function AttendanceMatrixReport({ eventTypes, token, onResult }: EventTypeViewProps) {
  const [eventTypeIds, setEventTypeIds] = useState<string[]>([]);
  const [result, setResult] = useState<AttendanceMatrixResult | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);
  const [isPending, startTransition] = useTransition();

  function handleRun() {
    setLoadError(null);
    setHasSearched(true);
    startTransition(async () => {
      const params = new URLSearchParams();
      for (const id of eventTypeIds) params.append('event_type_id', id);

      try {
        const res = await fetch(`/api/reports/attendance/matrix?${params.toString()}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const body = await res.json();
        if (!res.ok) {
          setLoadError(body?.error?.message ?? 'Failed to load attendance matrix');
          setResult(null);
          onResult(null);
          return;
        }
        const data = body.data as AttendanceMatrixResult;
        setResult(data);
        onResult({
          reportKey: 'attendance-matrix',
          ...buildAttendanceMatrixExport(data),
          filters: { event_type_ids: eventTypeIds },
          rowCount: data.rows.length,
        });
      } catch {
        setLoadError('Failed to load attendance matrix');
        setResult(null);
        onResult(null);
      }
    });
  }

  return (
    <div>
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end gap-3">
          <EventTypeCheckboxList eventTypes={eventTypes} selected={eventTypeIds} onChange={setEventTypeIds} />
          <button
            onClick={handleRun}
            disabled={isPending}
            className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
          >
            {isPending ? 'Loading...' : 'Run Matrix'}
          </button>
        </div>

        {loadError && (
          <p className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{loadError}</p>
        )}

        {!hasSearched && !loadError && (
          <p className="py-8 text-center text-sm text-zinc-400">Choose event types (or leave empty for all) and run the matrix.</p>
        )}

        {hasSearched && !isPending && result && result.rows.length === 0 && (
          <p className="py-8 text-center text-sm text-zinc-400">No attendance records match these filters.</p>
        )}

        {result && result.rows.length > 0 && (
          <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
            <table className="w-full text-sm">
              <thead className="bg-zinc-50 dark:bg-zinc-900">
                <tr>
                  <th rowSpan={2} className="px-4 py-2 text-left align-bottom font-medium text-zinc-500">Member</th>
                  {result.years.map((year) => (
                    <th key={year} colSpan={3} className="px-4 py-2 text-center font-medium text-zinc-500">{year}</th>
                  ))}
                </tr>
                <tr>
                  {result.years.flatMap((year) => [
                    <th key={`${year}-p`} className="px-2 py-1 text-center text-xs font-medium text-zinc-400">Present</th>,
                    <th key={`${year}-a`} className="px-2 py-1 text-center text-xs font-medium text-zinc-400">Absent</th>,
                    <th key={`${year}-pct`} className="px-2 py-1 text-center text-xs font-medium text-zinc-400">%</th>,
                  ])}
                </tr>
              </thead>
              <tbody>
                {result.rows.map((row) => (
                  <tr key={row.member_id} className="border-t border-zinc-100 dark:border-zinc-800">
                    <td className="px-4 py-2 text-zinc-700 dark:text-zinc-300">{row.first_name} {row.last_name}</td>
                    {row.years.flatMap((cell) => [
                      <td key={`${row.member_id}-${cell.year}-p`} className="px-2 py-2 text-center text-zinc-600 dark:text-zinc-400">{cell.present}</td>,
                      <td key={`${row.member_id}-${cell.year}-a`} className="px-2 py-2 text-center text-zinc-600 dark:text-zinc-400">{cell.absent}</td>,
                      <td key={`${row.member_id}-${cell.year}-pct`} className="px-2 py-2 text-center font-medium text-zinc-700 dark:text-zinc-300">{formatPercent(cell.percent)}</td>,
                    ])}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

// FP-322: the Absent number in a Member row opens a card with each missed meeting (date, event, reason).
// The table sits in an overflow-x-auto wrapper that would clip an absolutely positioned card, so the card
// is portalled to document.body with fixed positioning. Reasons are personal text and stay on screen only.
type AbsenceLoad = { status: 'loading' } | { status: 'error' } | { status: 'ok'; items: AbsenceItem[] };
interface OpenCard {
  memberId: string;
  pinned: boolean;
}

const REASON_SOURCE_LABEL = { member: 'Member:', leader: 'Leader:', admin: 'Admin:' } as const;
const CARD_MAX_HEIGHT_PX = 256; // 16rem

function AbsenceCell({
  memberId,
  label,
  count,
  timeZone,
  entry,
  openCard,
  setOpenCard,
  ensureLoaded,
}: {
  memberId: string;
  label: string;
  count: number;
  timeZone: string;
  entry: AbsenceLoad | undefined;
  openCard: OpenCard | null;
  setOpenCard: Dispatch<SetStateAction<OpenCard | null>>;
  ensureLoaded: (memberId: string) => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; width: number } | null>(null);
  const isOpen = openCard?.memberId === memberId;
  const pinned = isOpen && openCard.pinned;

  function clearTimer() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }

  // Cleared on unmount so a pending hover never fires on a row that is gone.
  useEffect(() => clearTimer, []);

  function place() {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(window.innerWidth * 0.9, 384); // min(90vw, 24rem)
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const spaceBelow = window.innerHeight - rect.bottom;
    // Under the button; above it when there is no room below and more room above.
    if (spaceBelow < CARD_MAX_HEIGHT_PX + 12 && rect.top > spaceBelow) {
      setPos({ left, bottom: window.innerHeight - rect.top + 4, width });
    } else {
      setPos({ left, top: rect.bottom + 4, width });
    }
  }

  function openNow(pin: boolean) {
    clearTimer();
    place();
    ensureLoaded(memberId);
    setOpenCard({ memberId, pinned: pin });
  }

  function scheduleHoverOpen() {
    clearTimer();
    timer.current = setTimeout(() => openNow(false), 150);
  }

  // Hover-opened cards close shortly after the pointer leaves; a click pins the card open.
  function scheduleHoverClose() {
    clearTimer();
    timer.current = setTimeout(() => {
      setOpenCard((c) => (c && c.memberId === memberId && !c.pinned ? null : c));
    }, 150);
  }

  function handleClick() {
    clearTimer();
    if (isOpen && pinned) setOpenCard(null);
    else openNow(true);
  }

  useEffect(() => {
    if (!isOpen) return;
    const closeIt = () => setOpenCard((c) => (c && c.memberId === memberId ? null : c));
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      closeIt();
      buttonRef.current?.focus();
    };
    const onDown = (e: Event) => {
      const t = e.target as Node;
      if (cardRef.current?.contains(t) || buttonRef.current?.contains(t)) return;
      closeIt();
    };
    // A scroll inside the card itself must not close it.
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && cardRef.current?.contains(e.target)) return;
      closeIt();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', closeIt);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', closeIt);
    };
  }, [isOpen, memberId, setOpenCard]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        onClick={handleClick}
        onPointerEnter={(e) => { if (e.pointerType === 'mouse') scheduleHoverOpen(); }}
        onPointerLeave={(e) => { if (e.pointerType === 'mouse') scheduleHoverClose(); }}
        className="cursor-pointer underline decoration-dotted underline-offset-4 hover:text-zinc-900 dark:hover:text-zinc-100"
      >
        {count}
      </button>
      {isOpen && pos && createPortal(
        <div
          ref={cardRef}
          role="dialog"
          aria-label={`Absences for ${label}`}
          onPointerEnter={(e) => { if (e.pointerType === 'mouse') clearTimer(); }}
          onPointerLeave={(e) => { if (e.pointerType === 'mouse') scheduleHoverClose(); }}
          style={{ position: 'fixed', left: pos.left, top: pos.top, bottom: pos.bottom, width: pos.width, maxHeight: `${CARD_MAX_HEIGHT_PX}px` }}
          className="z-50 overflow-y-auto rounded-xl border border-zinc-200 bg-white p-3 text-left shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
        >
          {!entry || entry.status === 'loading' ? (
            <p className="text-sm text-zinc-500">Loading...</p>
          ) : entry.status === 'error' ? (
            <p className="text-sm text-red-600 dark:text-red-400">Could not load the reasons. Try again.</p>
          ) : entry.items.length === 0 ? (
            <p className="text-sm text-zinc-500">No absences found.</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {entry.items.map((item) => (
                <li key={item.event_id}>
                  <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                    {formatEventDate(item.start_datetime, timeZone)} · {item.event_name}
                  </div>
                  {item.reason_source === 'no_report' ? (
                    <div className="text-xs italic text-zinc-500">{item.reason}</div>
                  ) : item.reason ? (
                    <div className="text-xs text-zinc-700 dark:text-zinc-300">
                      {item.reason_source ? `${REASON_SOURCE_LABEL[item.reason_source]} ` : ''}{item.reason}
                    </div>
                  ) : (
                    <div className="text-xs italic text-zinc-500">No reason given</div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>,
        document.body,
      )}
    </>
  );
}

// FP-130: date-range attendance percentage at Member/Group/Community
// granularity. Additive section below the existing detail table, same as
// the matrix section above.
export function AttendancePercentageReport({ eventTypes, token, onResult, timeZone }: EventTypeViewProps & { timeZone: string }) {
  const [eventTypeIds, setEventTypeIds] = useState<string[]>([]);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [granularity, setGranularity] = useState<AttendanceGranularity>('MEMBER');
  const [maxPercent, setMaxPercent] = useState('');
  const [rows, setRows] = useState<AttendancePercentageRow[] | null>(null);
  // FP-321: who has no data, and what the run that produced `rows` used (the inputs can change afterwards).
  const [meta, setMeta] = useState<AttendancePercentageMeta | null>(null);
  const [ranWith, setRanWith] = useState<{
    maxPercent?: number;
    granularity: AttendanceGranularity;
    dateFrom: string;
    dateTo: string;
    eventTypeIds: string[];
  } | null>(null);
  // FP-322: absence cards. The cache belongs to one run: it is replaced (and the open card closed) every
  // time a run finishes, and a response that arrives for an older run is dropped.
  const [openCard, setOpenCard] = useState<OpenCard | null>(null);
  const [absences, setAbsences] = useState<Record<string, AbsenceLoad>>({});
  const absencesRef = useRef<Record<string, AbsenceLoad>>({}); // read in event handlers only, mirrors `absences`
  const absenceRun = useRef(0);

  function setAbsence(run: number, memberId: string, value: AbsenceLoad) {
    if (run !== absenceRun.current) return; // an older run's answer is dropped
    absencesRef.current = { ...absencesRef.current, [memberId]: value };
    setAbsences(absencesRef.current);
  }
  const [loadError, setLoadError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);
  const [isPending, startTransition] = useTransition();

  function resetAbsences() {
    absenceRun.current += 1;
    absencesRef.current = {};
    setAbsences({});
    setOpenCard(null);
  }

  function ensureLoaded(memberId: string) {
    const existing = absencesRef.current[memberId];
    if (!ranWith || (existing && existing.status !== 'error')) return;
    const run = absenceRun.current;
    setAbsence(run, memberId, { status: 'loading' });

    const params = new URLSearchParams();
    params.set('member_id', memberId);
    params.set('date_from', ranWith.dateFrom);
    params.set('date_to', ranWith.dateTo);
    for (const id of ranWith.eventTypeIds) params.append('event_type_id', id);

    fetch(`/api/reports/attendance/percentage/absences?${params.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(async (res) => {
        if (!res.ok) throw new Error('request failed');
        const body = await res.json();
        return (body?.data?.items ?? []) as AbsenceItem[];
      })
      .then((items) => setAbsence(run, memberId, { status: 'ok', items }))
      .catch(() => setAbsence(run, memberId, { status: 'error' }));
  }

  function handleRun() {
    if (!dateFrom || !dateTo) {
      setLoadError('Start and end date are required');
      return;
    }
    // FP-321: the threshold only applies to Member and Group; an empty box means no filter.
    const parsedMax = granularity === 'COMMUNITY' ? ({ ok: true, value: undefined } as const) : parseMaxPercent(maxPercent);
    if (!parsedMax.ok) {
      setLoadError(parsedMax.message);
      return;
    }
    const usedMax = parsedMax.value;
    setLoadError(null);
    setHasSearched(true);
    startTransition(async () => {
      const params = new URLSearchParams();
      params.set('date_from', dateFrom);
      params.set('date_to', dateTo);
      params.set('granularity', granularity);
      for (const id of eventTypeIds) params.append('event_type_id', id);
      if (usedMax !== undefined) params.set('max_percent', String(usedMax));

      try {
        const res = await fetch(`/api/reports/attendance/percentage?${params.toString()}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const body = await res.json();
        if (!res.ok) {
          setLoadError(body?.error?.message ?? 'Failed to load attendance percentage');
          setRows(null);
          setMeta(null);
          resetAbsences();
          onResult(null);
          return;
        }
        const data = body.data as AttendancePercentageRow[];
        setRows(data);
        setMeta((body.meta ?? null) as AttendancePercentageMeta | null);
        setRanWith({ maxPercent: usedMax, granularity, dateFrom, dateTo, eventTypeIds });
        resetAbsences();
        onResult({
          reportKey: 'attendance-percentage',
          ...buildAttendancePercentageExport(data, granularity, timeZone),
          filters: {
            date_from: dateFrom,
            date_to: dateTo,
            granularity,
            event_type_ids: eventTypeIds,
            ...(usedMax !== undefined && { max_percent: usedMax }),
          },
          rowCount: data.length,
        });
      } catch {
        setLoadError('Failed to load attendance percentage');
        setRows(null);
        setMeta(null);
        resetAbsences();
        onResult(null);
      }
    });
  }

  const labelHeader = granularity === 'MEMBER' ? 'Member' : granularity === 'GROUP' ? 'Group' : 'Community';

  // FP-321: wording follows the run that produced the rows, not the inputs as they are now.
  const noun = ranWith?.granularity === 'GROUP' ? 'groups' : 'members';
  const usedMaxText = ranWith?.maxPercent !== undefined ? `${ranWith.maxPercent}%` : '';

  return (
    <div>
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1">
            <label className="text-xs text-zinc-500">From</label>
            <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className={inputClass} />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs text-zinc-500">To</label>
            <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className={inputClass} />
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-xs text-zinc-500">Granularity</span>
            <div className="flex items-center gap-3 rounded-lg border border-zinc-200 px-3 py-2 dark:border-zinc-700">
              {(['MEMBER', 'GROUP', 'COMMUNITY'] as AttendanceGranularity[]).map((g) => (
                <label key={g} className="flex items-center gap-1.5 text-sm text-zinc-700 dark:text-zinc-300">
                  <input
                    type="radio"
                    name="attendance-percentage-granularity"
                    checked={granularity === g}
                    onChange={() => {
                      setGranularity(g);
                      if (g === 'COMMUNITY') setMaxPercent('');
                    }}
                  />
                  {g === 'MEMBER' ? 'Member' : g === 'GROUP' ? 'Group' : 'Community'}
                </label>
              ))}
            </div>
          </div>
          {granularity !== 'COMMUNITY' && (
            <div className="flex flex-col gap-1">
              <label htmlFor="attendance-percentage-max" className="text-xs text-zinc-500">Show only at or below (%)</label>
              <input
                id="attendance-percentage-max"
                type="number"
                min={0}
                max={100}
                step="any"
                placeholder="e.g. 75"
                value={maxPercent}
                onChange={(e) => setMaxPercent(e.target.value)}
                className={`${inputClass} w-36`}
              />
            </div>
          )}
          <EventTypeCheckboxList eventTypes={eventTypes} selected={eventTypeIds} onChange={setEventTypeIds} />
          <button
            onClick={handleRun}
            disabled={isPending}
            className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
          >
            {isPending ? 'Loading...' : 'Run Report'}
          </button>
        </div>

        {loadError && (
          <p className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{loadError}</p>
        )}

        {!hasSearched && !loadError && (
          <p className="py-8 text-center text-sm text-zinc-400">Choose a date range and granularity, then run the report.</p>
        )}

        {hasSearched && !isPending && rows && rows.length === 0 && (
          <p className="py-8 text-center text-sm text-zinc-400">
            {ranWith?.maxPercent !== undefined && meta && meta.total_with_data > 0
              ? `No ${noun} are at or below ${usedMaxText} in this date range.`
              : 'No attendance records match these filters.'}
          </p>
        )}

        {rows && rows.length > 0 && ranWith?.maxPercent !== undefined && meta && (
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Showing {rows.length} of {meta.total_with_data} {noun} at or below {usedMaxText}
          </p>
        )}

        {rows && rows.length > 0 && (
          <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
            <table className="w-full text-sm">
              <thead className="bg-zinc-50 dark:bg-zinc-900">
                <tr>
                  <th className="px-4 py-2 text-left font-medium text-zinc-500">{labelHeader}</th>
                  <th className="px-4 py-2 text-left font-medium text-zinc-500">Present</th>
                  <th className="px-4 py-2 text-left font-medium text-zinc-500">Absent</th>
                  <th className="px-4 py-2 text-left font-medium text-zinc-500">%</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.key} className="border-t border-zinc-100 dark:border-zinc-800">
                    <td className="px-4 py-2 text-zinc-700 dark:text-zinc-300">{row.label}</td>
                    <td className="px-4 py-2 text-zinc-600 dark:text-zinc-400">{row.present}</td>
                    <td className="px-4 py-2 text-zinc-600 dark:text-zinc-400">
                      {ranWith?.granularity === 'MEMBER' && row.absent > 0 ? (
                        <AbsenceCell
                          memberId={row.key}
                          label={row.label}
                          count={row.absent}
                          timeZone={timeZone}
                          entry={absences[row.key]}
                          openCard={openCard}
                          setOpenCard={setOpenCard}
                          ensureLoaded={ensureLoaded}
                        />
                      ) : (
                        row.absent
                      )}
                    </td>
                    <td className="px-4 py-2 font-medium text-zinc-700 dark:text-zinc-300">{formatPercent(row.percent)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {hasSearched && !isPending && rows && meta && meta.no_data.count > 0 && (
          <details className="rounded-xl border border-zinc-200 dark:border-zinc-800">
            <summary className="cursor-pointer select-none px-4 py-3 text-sm font-medium text-zinc-700 dark:text-zinc-300">
              {meta.no_data.count === 1
                ? `1 ${meta.no_data.kind} has no data`
                : `${meta.no_data.count} ${meta.no_data.kind === 'group' ? 'groups' : 'members'} have no data`}
            </summary>
            <div className="border-t border-zinc-200 px-4 py-3 dark:border-zinc-800">
              <p className="mb-2 text-xs text-zinc-500">No completed event with a recorded outcome in this date range.</p>
              <ul className="flex flex-col gap-0.5 text-sm text-zinc-700 dark:text-zinc-300">
                {meta.no_data.items.map((item) => (
                  <li key={item.key}>{item.label}</li>
                ))}
              </ul>
            </div>
          </details>
        )}
      </div>
    </div>
  );
}

export function AttendanceDetailReport({ events, groups, members, token, timeZone, onResult }: DetailProps) {
  const [eventId, setEventId] = useState('');
  const [eventDate, setEventDate] = useState('');
  const [groupId, setGroupId] = useState('');
  const [memberId, setMemberId] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [rows, setRows] = useState<AttendanceReportRow[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);
  const [isPending, startTransition] = useTransition();

  const visibleEvents = filterByLocalDate(events, eventDate);

  function handleEventDateChange(value: string) {
    setEventDate(value);
    const filtered = filterByLocalDate(events, value);
    if (eventId && !filtered.some((ev) => ev.id === eventId)) {
      setEventId('');
    }
  }

  function handleRun() {
    setLoadError(null);
    setHasSearched(true);
    startTransition(async () => {
      const params = new URLSearchParams();
      if (eventId) params.set('event_id', eventId);
      if (groupId) params.set('group_id', groupId);
      if (memberId) params.set('member_id', memberId);
      if (dateFrom) params.set('date_from', dateFrom);
      if (dateTo) params.set('date_to', dateTo);

      try {
        const res = await fetch(`/api/reports/attendance?${params.toString()}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const body = await res.json();
        if (!res.ok) {
          setLoadError(body?.error?.message ?? 'Failed to load Attendance report');
          setRows(null);
          onResult(null);
          return;
        }
        const data = body.data as AttendanceReportRow[];
        setRows(data);
        onResult({
          reportKey: 'attendance-detail',
          ...buildAttendanceDetailExport(data, timeZone),
          filters: {
            ...(eventId && { event_id: eventId }),
            ...(groupId && { group_id: groupId }),
            ...(memberId && { member_id: memberId }),
            ...(dateFrom && { date_from: dateFrom }),
            ...(dateTo && { date_to: dateTo }),
          },
          rowCount: data.length,
        });
      } catch {
        setLoadError('Failed to load Attendance report');
        setRows(null);
        onResult(null);
      }
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1">
          <label className="text-xs text-zinc-500">Event Date</label>
          <input
            type="date"
            value={eventDate}
            onChange={(e) => handleEventDateChange(e.target.value)}
            className={inputClass}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-xs text-zinc-500">Event</label>
          <select value={eventId} onChange={(e) => setEventId(e.target.value)} className={inputClass}>
            <option value="">All events</option>
            {visibleEvents.map((ev) => (
              <option key={ev.id} value={ev.id}>{ev.name}</option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-xs text-zinc-500">Group</label>
          <select value={groupId} onChange={(e) => setGroupId(e.target.value)} className={inputClass}>
            <option value="">All groups</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>{g.name}</option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-xs text-zinc-500">Member</label>
          <select value={memberId} onChange={(e) => setMemberId(e.target.value)} className={inputClass}>
            <option value="">All members</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>{memberDisplayName(m)}</option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-xs text-zinc-500">From</label>
          <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className={inputClass} />
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-xs text-zinc-500">To</label>
          <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className={inputClass} />
        </div>
        <button
          onClick={handleRun}
          disabled={isPending}
          className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
        >
          {isPending ? 'Loading...' : 'Run Report'}
        </button>
      </div>

      {loadError && (
        <p className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{loadError}</p>
      )}

      {!hasSearched && !loadError && (
        <p className="py-8 text-center text-sm text-zinc-400">Choose filters and run the report.</p>
      )}

      {hasSearched && !isPending && rows && rows.length === 0 && (
        <p className="py-8 text-center text-sm text-zinc-400">No attendance records match these filters.</p>
      )}

      {rows && rows.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
          <table className="w-full text-sm">
            <thead className="bg-zinc-50 dark:bg-zinc-900">
              <tr>
                <th className="px-4 py-2 text-left font-medium text-zinc-500">Event</th>
                <th className="px-4 py-2 text-left font-medium text-zinc-500">Date</th>
                <th className="px-4 py-2 text-left font-medium text-zinc-500">Member</th>
                <th className="px-4 py-2 text-left font-medium text-zinc-500">Self-Report</th>
                <th className="px-4 py-2 text-left font-medium text-zinc-500">Official Attendance</th>
                <th className="px-4 py-2 text-left font-medium text-zinc-500">Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={`${row.event_id}:${row.member_id}`} className="border-t border-zinc-100 dark:border-zinc-800">
                  <td className="px-4 py-2 text-zinc-700 dark:text-zinc-300">{row.event_name}</td>
                  <td className="px-4 py-2 text-zinc-700 dark:text-zinc-300">{formatEventDate(row.event_start_datetime, timeZone)}</td>
                  <td className="px-4 py-2 text-zinc-700 dark:text-zinc-300">{row.first_name} {row.last_name}</td>
                  <td className="px-4 py-2 text-zinc-500">{row.self_report_status ?? '—'}</td>
                  <td className="px-4 py-2 text-zinc-500">{row.attendance_status ?? '—'}</td>
                  <td className="px-4 py-2">
                    <span className={STATUS_CLASS[row.status]}>{STATUS_LABEL[row.status]}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
