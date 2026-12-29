// FP-328: pure, client-safe helpers to keep removed members out of the Attendance % Member list.
// A removed member is an anonymous shell ("Deactivated User" / "Self-deleted User") whose
// members.deleted_at is set. No imports.

interface MemberLookupRow {
  id: string;
  deleted_at?: string | null;
}

/** Ids of looked-up members that are removed (deleted_at set). A member that was not looked up is not in the set. */
export function removedMemberIds(memberRows: MemberLookupRow[]): Set<string> {
  const removed = new Set<string>();
  for (const m of memberRows) {
    if (m.deleted_at !== null && m.deleted_at !== undefined) removed.add(m.id);
  }
  return removed;
}

/** Drops the rows of removed members; every other row (including ids missing from the lookup) is kept, in order. */
export function dropRemovedMemberRows<T extends { key: string }>(rows: T[], removed: Set<string>): T[] {
  return rows.filter((r) => !removed.has(r.key));
}
