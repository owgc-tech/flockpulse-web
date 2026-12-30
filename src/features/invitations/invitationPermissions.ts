// FP-338: who may invite which role, and who may revoke which invitation. Pure: no
// imports at all, so it is safe in server code, client components and plain scripts.
// (Do not import src/lib/auth/middleware here: it pulls in server-only billing code.)

// A caller below Admin tier (a Leader) may invite these tiers only.
export const LEADER_INVITABLE_TIERS = ['MEMBER', 'LEADER'] as const;

// Admin tier may invite any tier. Everyone else: only LEADER_INVITABLE_TIERS; an
// unknown tier string is refused (fail-closed).
export function canInviteTier(callerIsAdminTier: boolean, tier: string): boolean {
  if (callerIsAdminTier) return true;
  return (LEADER_INVITABLE_TIERS as readonly string[]).includes(tier);
}

// Admin tier may revoke any invitation. Everyone else: only one they sent. The compare
// is exact (ids are compared as given, no case folding), and an empty id never matches.
export function canRevokeInvitation(input: {
  callerIsAdminTier: boolean;
  callerMemberId: string;
  invitedBy: string;
}): boolean {
  if (input.callerIsAdminTier) return true;
  return !!input.callerMemberId && input.invitedBy === input.callerMemberId;
}

// The role list a viewer may pick from in the invite form.
export function filterRoleCatalogForInviter<T extends { tier: string }>(
  entries: T[],
  callerIsAdminTier: boolean
): T[] {
  return entries.filter(e => canInviteTier(callerIsAdminTier, e.tier));
}

// The "invited_by_me" flag on a list row. Only a boolean leaves the server, never the id.
export function isInvitedByViewer(invitedBy: string, viewerMemberId: string | undefined): boolean {
  return viewerMemberId ? invitedBy === viewerMemberId : false;
}
