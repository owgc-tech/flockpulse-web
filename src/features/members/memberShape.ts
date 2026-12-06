import { isAdminTier } from '@/src/lib/auth/middleware';
import type { Role } from '@/src/lib/auth/middleware';

// FP-293: what a viewer may see of a member row returned by GET /api/members.
// Admin tier gets the row as is (the service no longer selects email). Every other role,
// and any role this code does not know (fail-closed: isAdminTier is false for it), gets
// only id and names.
export interface MemberNameFields {
  id: string;
  first_name: string;
  last_name: string;
}

export function shapeMemberForViewer<T extends MemberNameFields>(row: T, role: Role): T | MemberNameFields {
  if (isAdminTier(role)) return row;
  return { id: row.id, first_name: row.first_name, last_name: row.last_name };
}
