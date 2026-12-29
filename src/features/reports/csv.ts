// FP-320: pure, client-safe CSV helpers. No imports.

const FORMULA_PREFIXES = ['=', '+', '-', '@', '\t', '\r'];

/**
 * Spreadsheet formula injection guard: a STRING that starts with = + - @ tab or CR gets a single
 * quote in front, so Excel and Sheets read it as text. Never applied to numbers.
 */
export function neutralizeFormula(s: string): string {
  return s.length > 0 && FORMULA_PREFIXES.includes(s[0]) ? `'${s}` : s;
}

export function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return String(value);
  const text = neutralizeFormula(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** UTF-8 BOM first (so Excel reads accented names correctly), CRLF line endings. */
export function buildCsv(headers: string[], rows: (string | number | null)[][]): string {
  const lines = [headers, ...rows].map((line) => line.map(escapeCsvCell).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n';
}
