// FP-321: pure, client-safe helpers for the "at or below a percentage" filter on the Attendance %
// report, and for the "no data" list. No imports. The API does the filtering so the CSV export
// (FP-320) matches what the screen shows.

export interface PercentRow {
  key: string;
  label: string;
  percent: number | null;
}

/** Who has no data in the range, and what kind of thing they are. Sent as `meta` next to `data`. */
export interface AttendancePercentageMeta {
  total_with_data: number;
  no_data: {
    kind: 'member' | 'group';
    count: number;
    items: { key: string; label: string }[];
  };
}

export type ParsedMaxPercent =
  | { ok: true; value: number | undefined }
  | { ok: false; message: string };

export const MAX_PERCENT_MESSAGE = 'max_percent must be a number from 0 to 100';

/** Empty or missing means "no filter". Plain decimal numbers 0..100 only ("1e2", "-1", " 75", "NaN" are rejected). */
export function parseMaxPercent(raw: string | null | undefined): ParsedMaxPercent {
  if (raw === null || raw === undefined || raw === '') return { ok: true, value: undefined };
  if (!/^\d+(\.\d+)?$/.test(raw)) return { ok: false, message: MAX_PERCENT_MESSAGE };
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 100) return { ok: false, message: MAX_PERCENT_MESSAGE };
  return { ok: true, value };
}

/**
 * Keeps rows whose percent is known and at or below maxPercent (inclusive), lowest first, ties by
 * label. Percents are already rounded to one decimal, so the comparison uses what the screen shows.
 * Returns a new array; the input is not changed.
 */
export function filterAtOrBelow<T extends PercentRow>(rows: T[], maxPercent: number): T[] {
  return rows
    .filter((r) => r.percent !== null && r.percent <= maxPercent)
    .sort((a, b) => (a.percent as number) - (b.percent as number) || a.label.localeCompare(b.label));
}

/** Scoped members whose id is not in memberIdsWithData, sorted by label. */
export function computeNoDataMembers(
  scopedMembers: { id: string; label: string }[],
  memberIdsWithData: Set<string> | string[],
): { key: string; label: string }[] {
  const withData = memberIdsWithData instanceof Set ? memberIdsWithData : new Set(memberIdsWithData);
  return scopedMembers
    .filter((m) => !withData.has(m.id))
    .map((m) => ({ key: m.id, label: m.label }))
    .sort((a, b) => a.label.localeCompare(b.label));
}
