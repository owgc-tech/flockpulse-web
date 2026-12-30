import { createClient } from '@supabase/supabase-js';
import { listRoleCatalog } from '@/src/features/role-catalog/role-catalog.service';
import { ROLE_LABELS } from '@/src/lib/auth/roleLabels';
import { memberDisplayName } from '@/src/features/members/memberDisplay';
import type { InvitationDisplayRow, InvitationRow, MemberRole } from './invitation.types';
import { isInvitedByViewer } from './invitationPermissions';

function serviceClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

const INVITATION_COLS = 'id, tenant_id, email, role, role_catalog_entry_id, group_id, invited_by, auth_user_id, status, invited_at, responded_at';

export async function insertInvitation(params: {
  tenantId: string;
  email: string;
  role: MemberRole;
  roleCatalogEntryId: string | null;
  groupId: string | null;
  invitedBy: string;
  authUserId: string;
}): Promise<InvitationRow> {
  const { data, error } = await serviceClient()
    .from('invitations')
    .insert({
      tenant_id: params.tenantId,
      email: params.email,
      role: params.role,
      role_catalog_entry_id: params.roleCatalogEntryId,
      group_id: params.groupId,
      invited_by: params.invitedBy,
      auth_user_id: params.authUserId,
      status: 'PENDING',
    })
    .select(INVITATION_COLS)
    .single();

  if (error) throw error;
  return data as InvitationRow;
}

export async function listInvitations(tenantId: string): Promise<InvitationRow[]> {
  const { data, error } = await serviceClient()
    .from('invitations')
    .select(INVITATION_COLS)
    .eq('tenant_id', tenantId)
    .order('invited_at', { ascending: false });

  if (error) throw error;
  return (data ?? []) as InvitationRow[];
}

// Returns invitations with group_id → group name and invited_by → inviter name resolved.
// Two-step lookup avoids PostgREST embed ambiguity (multiple FK paths to members/groups).
export async function listInvitationsWithNames(tenantId: string, viewerMemberId?: string): Promise<InvitationDisplayRow[]> {
  const db = serviceClient();
  const rows = await listInvitations(tenantId);
  if (rows.length === 0) return [];

  const groupIds = [...new Set(rows.map(r => r.group_id).filter(Boolean))] as string[];
  const memberIds = [...new Set(rows.map(r => r.invited_by))];
  // FP-318: the logins of accepted invitations, to find the member each one became.
  const acceptedUserIds = [
    ...new Set(rows.filter(r => r.status === 'ACCEPTED' && r.auth_user_id).map(r => r.auth_user_id)),
  ];

  const [groupsResult, membersResult, acceptedResult] = await Promise.all([
    groupIds.length > 0
      ? db.from('groups').select('id, name').in('id', groupIds)
      : Promise.resolve({ data: [], error: null }),
    db.from('members').select('id, first_name, last_name').in('id', memberIds),
    // FP-318: active members only (a removed member's name is never loaded), this tenant
    // only, and no email. complete_registration() sets members.user_id from the
    // invitation's own login, so this match is exact.
    acceptedUserIds.length > 0
      ? db.from('members')
          .select('id, user_id, first_name, last_name')
          .eq('tenant_id', tenantId)
          .in('user_id', acceptedUserIds)
          .is('deleted_at', null)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (groupsResult.error) throw groupsResult.error;
  if (membersResult.error) throw membersResult.error;
  if (acceptedResult.error) throw acceptedResult.error;

  const groupMap = new Map((groupsResult.data ?? []).map(g => [g.id, g.name as string]));
  const memberMap = new Map(
    (membersResult.data ?? []).map(m => [m.id, `${m.first_name} ${m.last_name}`])
  );
  const acceptedMap = new Map(
    (acceptedResult.data ?? []).map(m => [
      m.user_id as string,
      { id: m.id as string, name: memberDisplayName(m) },
    ])
  );

  // DIP-FP-192-web: same resolve-once-fall-back-to-ROLE_LABELS pattern as
  // members/service.ts's buildRoleDisplayNameMap/resolveRoleDisplayName.
  const roleCatalogEntries = await listRoleCatalog(tenantId);
  const roleNameMap = new Map(roleCatalogEntries.map(e => [e.id, e.name]));

  return rows.map(r => ({
    id: r.id,
    email: r.email,
    role: r.role,
    role_display_name: (r.role_catalog_entry_id && roleNameMap.get(r.role_catalog_entry_id)) || ROLE_LABELS[r.role] || r.role,
    status: r.status,
    group_name: r.group_id ? (groupMap.get(r.group_id) ?? null) : null,
    inviter_name: memberMap.get(r.invited_by) ?? r.invited_by,
    // FP-338: only a flag, never the inviter's id.
    invited_by_me: isInvitedByViewer(r.invited_by, viewerMemberId),
    invited_at: r.invited_at,
    responded_at: r.responded_at,
    member: r.status === 'ACCEPTED' ? (acceptedMap.get(r.auth_user_id) ?? null) : null,
  }));
}

export async function getInvitationById(
  tenantId: string,
  invitationId: string
): Promise<InvitationRow | null> {
  const { data, error } = await serviceClient()
    .from('invitations')
    .select(INVITATION_COLS)
    .eq('id', invitationId)
    .eq('tenant_id', tenantId)
    .single();

  if (error) return null;
  return data as InvitationRow;
}

export async function pendingInvitationExistsForEmail(
  tenantId: string,
  email: string
): Promise<boolean> {
  const { count } = await serviceClient()
    .from('invitations')
    .select('id', { count: 'exact', head: true })
    .eq('tenant_id', tenantId)
    .eq('email', email)
    .eq('status', 'PENDING');

  return (count ?? 0) > 0;
}
