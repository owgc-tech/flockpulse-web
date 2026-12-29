// FP-323: pure, client-safe rule for a member who was expected at an event. No imports.
//
// A slot with no attendance row on a LOCKED event, where the member never self-reported and is still
// active, counts as DID_NOT_ATTEND. It is derived when a report runs and never saved. Nothing here
// can produce ATTENDED: only a leader or admin confirmation does that.

export type SlotAttendance = 'ATTENDED' | 'DID_NOT_ATTEND';

export interface DeriveSlotInput {
  recorded: SlotAttendance | null;
  isLocked: boolean;
  hasSelfReport: boolean;
  isActiveMember: boolean;
}

export function deriveSlotAttendance(input: DeriveSlotInput): { status: SlotAttendance | null; derived: boolean } {
  // A recorded outcome is official and is never overridden.
  if (input.recorded !== null) return { status: input.recorded, derived: false };
  if (input.isLocked && !input.hasSelfReport && input.isActiveMember) {
    return { status: 'DID_NOT_ATTEND', derived: true };
  }
  // COMPLETED but still open, a "Yes" waiting for a leader, or a removed member: stays pending (excluded).
  return { status: null, derived: false };
}
