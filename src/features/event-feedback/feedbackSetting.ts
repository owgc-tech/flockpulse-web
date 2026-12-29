// FP-335: the feedback on/off switch. Pure, no imports.
//
// The effective setting for an event is: community ON and event ON. A missing or null value
// counts as enabled (rows that predate the columns, or a select that did not ask for them).

export const FEEDBACK_OFF_MESSAGE = 'Feedback is turned off for this event.';

export function isFeedbackEnabled(
  communityEnabled: boolean | null | undefined,
  eventEnabled: boolean | null | undefined
): boolean {
  return (communityEnabled ?? true) && (eventEnabled ?? true);
}

// Who may change an event's feedback switch: the event's owner (whatever the owner's role) and
// Admin tier for any event. `adminTier` is the caller's isAdminTier(role). An event with no
// owner (owner_member_id null) can only be changed by Admin tier. This rule is only about the
// feedback switch; who may edit an event is unchanged.
export function canChangeEventFeedbackSwitch(args: {
  adminTier: boolean;
  callerMemberId: string | null | undefined;
  ownerMemberId: string | null | undefined;
}): boolean {
  if (args.adminTier) return true;
  return !!args.callerMemberId && !!args.ownerMemberId && args.callerMemberId === args.ownerMemberId;
}
