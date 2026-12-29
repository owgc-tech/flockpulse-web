// FP-320: pure, client-safe date helpers that use the community's timezone instead of the
// browser's. Same Intl approach as toTenantDateString in autoAssign.service.ts (not imported:
// that file is server-only).

/** Same look as new Date(x).toLocaleDateString(), but in the given IANA timezone. */
export function formatEventDate(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat(undefined, { timeZone }).format(new Date(iso));
}

/** YYYY-MM-DD in the given IANA timezone (en-CA formats as ISO). */
export function formatIsoDateInTimeZone(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(iso));
}
