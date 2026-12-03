import { isAdminTier } from '@/src/lib/auth/middleware';
import type { Role } from '@/src/lib/auth/middleware';

// FP-291: which members a caller may see/confirm in the confirmations flow.
// Rank-based and fail-closed: only Admin tier (rank 3) gets ALL; every other role
// (LEADER, PASTORAL_LEADER, MEMBER, and any role added later) is ASSIGNED_ONLY.
// Never compare the role to a literal string here — PASTORAL_LEADER has the same rank
// as LEADER and must be scoped the same way.
export type MemberScope = 'ASSIGNED_ONLY' | 'ALL';

export function memberScopeFor(role: Role): MemberScope {
  return isAdminTier(role) ? 'ALL' : 'ASSIGNED_ONLY';
}
