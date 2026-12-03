import { createClient, type SupabaseClient } from '@supabase/supabase-js';

function serviceClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

export interface CreateGroupAssignmentInput {
  tenantId: string;
  memberId: string;
  groupId: string;
}

export interface CreateLeaderAssignmentInput {
  tenantId: string;
  memberId: string;
  leaderMemberId: string;
}

function notFoundError(message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = 'NOT_FOUND';
  return err;
}

// FP-292: the id must be a member of THIS tenant. Not-in-tenant and does-not-exist give
// the same NOT_FOUND, so nothing leaks about other tenants. No "is active" rule here
// (deliberately unchanged).
async function assertMemberInTenant(client: SupabaseClient, memberId: string, tenantId: string, label: string) {
  const { data, error } = await client
    .from('members')
    .select('id')
    .eq('id', memberId)
    .eq('tenant_id', tenantId)
    .maybeSingle();
  if (error) {
    // A malformed uuid is just "not found" for the caller.
    if (error.code === '22P02') throw notFoundError(`${label} not found`);
    throw error;
  }
  if (!data) throw notFoundError(`${label} not found`);
}

// FP-292: second line of defence. The trigger validate_assignment_tenant() raises
// CROSS_TENANT_ACCESS (member, group or leader outside the tenant); answer it as 404.
function mapCrossTenant(error: { message?: string }): void {
  if (error.message?.includes('CROSS_TENANT_ACCESS')) {
    throw notFoundError('Member, leader or group not found');
  }
}

export async function listAssignments(tenantId: string) {
  const { data, error } = await serviceClient()
    .from('assignments')
    .select('id, member_id, assignment_type, group_id, leader_member_id, created_at')
    .eq('tenant_id', tenantId)
    .is('deleted_at', null)
    .order('created_at', { ascending: true });

  if (error) throw error;
  return data;
}

export async function createGroupAssignment(input: CreateGroupAssignmentInput, client: SupabaseClient = serviceClient()) {
  await assertMemberInTenant(client, input.memberId, input.tenantId, 'Member');
  const { data, error } = await client
    .from('assignments')
    .insert({
      tenant_id: input.tenantId,
      member_id: input.memberId,
      assignment_type: 'GROUP',
      group_id: input.groupId,
    })
    .select('id, member_id, assignment_type, group_id, created_at')
    .single();

  if (error) {
    if (error.code === '23505') {
      const err = new Error('Member already has an active assignment to this group') as Error & { code: string };
      err.code = 'DUPLICATE_ASSIGNMENT';
      throw err;
    }
    mapCrossTenant(error);
    throw error;
  }
  return data;
}

export async function createLeaderAssignment(input: CreateLeaderAssignmentInput, client: SupabaseClient = serviceClient()) {
  await assertMemberInTenant(client, input.memberId, input.tenantId, 'Member');
  await assertMemberInTenant(client, input.leaderMemberId, input.tenantId, 'Leader');
  const { data, error } = await client
    .from('assignments')
    .insert({
      tenant_id: input.tenantId,
      member_id: input.memberId,
      assignment_type: 'LEADER',
      leader_member_id: input.leaderMemberId,
    })
    .select('id, member_id, assignment_type, leader_member_id, created_at')
    .single();

  if (error) {
    if (error.code === '23505') {
      const err = new Error('Member already has an active assignment to this leader') as Error & { code: string };
      err.code = 'DUPLICATE_ASSIGNMENT';
      throw err;
    }
    mapCrossTenant(error);
    throw error;
  }
  return data;
}

// Soft-delete only — matches the no-DELETE-policy decision in the migration.
export async function softDeleteAssignment(id: string, tenantId: string) {
  const { error } = await serviceClient()
    .from('assignments')
    .update({ deleted_at: new Date().toISOString() })
    .eq('id', id)
    .eq('tenant_id', tenantId)
    .is('deleted_at', null);

  if (error) {
    // DIP-FP-181: mirrors members.service.ts's exact P0001 + message-substring
    // pattern for FP-29-style guard triggers — trigger_block_manual_removal_
    // from_system_group blocks soft-deleting an Everyone/system-group
    // assignment row while the member is still Active.
    if (error.code === 'P0001' && error.message?.includes('SYSTEM_MANAGED_GROUP')) {
      const err = new Error(error.message) as Error & { code: string };
      err.code = 'SYSTEM_MANAGED_GROUP';
      throw err;
    }
    throw error;
  }
}

// FP-72: Edit-screen prefill — the member's current active LEADER assignment, if any.
export async function getActiveLeaderAssignment(memberId: string, tenantId: string) {
  const { data, error } = await serviceClient()
    .from('assignments')
    .select('id, member_id, leader_member_id, created_at')
    .eq('member_id', memberId)
    .eq('tenant_id', tenantId)
    .eq('assignment_type', 'LEADER')
    .is('deleted_at', null)
    .maybeSingle();

  if (error) throw error;
  return data;
}

// FP-72: atomic Pastoral Leader replace — thin wrapper over set_member_pastoral_leader(),
// which retires any existing active LEADER assignment(s) and inserts the new one (or just
// retires, if leaderMemberId is null) in a single transaction. Not two sequential
// .from('assignments') calls — see DIP-FP-69-FP-72's atomicity rule.
export async function setPastoralLeader(
  memberId: string, leaderMemberId: string | null, tenantId: string, actorMemberId: string
) {
  const { data, error } = await serviceClient().rpc('set_member_pastoral_leader', {
    p_member_id: memberId,
    p_leader_member_id: leaderMemberId,
    p_tenant_id: tenantId,
    p_actor_member_id: actorMemberId,
  });

  if (error) {
    const msg = error.message ?? '';
    if (msg.includes('CROSS_TENANT_ACCESS')) {
      const err = new Error(msg) as Error & { code: string };
      err.code = 'CROSS_TENANT_ACCESS';
      throw err;
    }
    throw error;
  }

  const row = Array.isArray(data) ? data[0] : data;
  return row ?? null; // null when leaderMemberId was null (cleared, nothing to return)
}

// FP-7: Leader-scoped read — returns only members assigned to this leader.
//
// FP-237: a removed member is detached from their leader at removal (remove_member()
// soft-deletes their LEADER row), and the deactivation guard counts only LEADER rows
// whose assigned member is not removed. activeOnly (default true) makes this lookup
// enforce the same rule itself, so the list an admin sees, the count on the edit
// screen and the number in the guard's error message always agree — even for a
// removed member's row that was never cleaned up. It also means leader-scoped rosters
// are worked out from the leader's CURRENT active members.
export async function getMyAssignedMembers(tenantId: string, leaderMemberId: string, activeOnly = true) {
  let q = serviceClient()
    .from('assignments')
    .select(`
      id,
      member_id,
      members!assignments_member_id_fkey${activeOnly ? '!inner' : ''} (
        id, email, first_name, last_name, role
      )
    `)
    .eq('tenant_id', tenantId)
    .eq('leader_member_id', leaderMemberId)
    .eq('assignment_type', 'LEADER')
    .is('deleted_at', null);
  if (activeOnly) q = q.is('members.deleted_at', null);
  const { data, error } = await q;

  if (error) throw error;
  return (data ?? []).map((row: Record<string, unknown>) => row.members);
}

// FP-71: Group Edit's Membership section — the group's current active membership.
// Returns the assignment id alongside member info so the frontend's Remove action can call
// the existing DELETE /api/assignments?id=<assignmentId> directly — no new write path.
//
// FP-237: removal soft-deletes the member's GROUP rows, so a removed member is no longer
// in any group; activeOnly (default true) enforces that here as well, so group screens
// and group-scoped reports (which resolve a group's members through this function)
// work from the group's CURRENT active members. Event-level rows are untouched.
export async function getGroupMembers(groupId: string, tenantId: string, activeOnly = true) {
  let q = serviceClient()
    .from('assignments')
    .select(`
      id,
      member_id,
      members!assignments_member_id_fkey${activeOnly ? '!inner' : ''} (
        id, email, first_name, last_name, role
      )
    `)
    .eq('tenant_id', tenantId)
    .eq('group_id', groupId)
    .eq('assignment_type', 'GROUP')
    .is('deleted_at', null);
  if (activeOnly) q = q.is('members.deleted_at', null);
  const { data, error } = await q;

  if (error) throw error;
  return (data ?? []).map((row: Record<string, unknown>) => ({
    assignment_id: row.id,
    ...(row.members as Record<string, unknown>),
  }));
}

// FP-73/FP-74: admin-facing lookup — same query as getMyAssignedMembers() (which already
// accepts an arbitrary leaderMemberId, not only the caller's own), aliased with a name that
// reads correctly for an Admin looking up ANY leader's assignees, not just their own. Backs
// both the Bulk Reassign screen ("N members currently assigned") and the blocked-deactivation
// UI (who's affected).
export async function getMembersAssignedToLeader(leaderMemberId: string, tenantId: string) {
  return getMyAssignedMembers(tenantId, leaderMemberId);
}

// FP-73: atomic bulk reassignment — thin wrapper over bulk_reassign_leader_members_with_audit(),
// which loops set_member_pastoral_leader() per affected member inside one transaction (no new
// assignment mechanism, per FP-73's own AC).
export async function bulkReassignLeaderMembers(
  outgoingLeaderId: string, incomingLeaderId: string, tenantId: string, actorMemberId: string
) {
  const { data, error } = await serviceClient().rpc('bulk_reassign_leader_members_with_audit', {
    p_outgoing_leader_id: outgoingLeaderId,
    p_incoming_leader_id: incomingLeaderId,
    p_tenant_id: tenantId,
    p_actor_member_id: actorMemberId,
  });

  if (error) {
    const msg = error.message ?? '';
    if (msg.includes('VALIDATION_ERROR')) {
      const err = new Error(msg) as Error & { code: string };
      err.code = 'VALIDATION_ERROR';
      throw err;
    }
    if (msg.includes('CROSS_TENANT_ACCESS')) {
      const err = new Error(msg) as Error & { code: string };
      err.code = 'CROSS_TENANT_ACCESS';
      throw err;
    }
    throw error;
  }

  const row = Array.isArray(data) ? data[0] : data;
  return row as { reassigned_count: number };
}
