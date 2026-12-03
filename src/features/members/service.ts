import { createClient } from '@supabase/supabase-js';
import {
  blockersMessage, hasBlockers, LAST_ADMIN_DEMOTION_MESSAGE,
  type RemovalAudience, type RemovalBlockers,
} from './removalBlockers';
import { listRoleCatalog, getRoleCatalogEntryById } from '@/src/features/role-catalog/role-catalog.service';
import { ROLE_LABELS } from '@/src/lib/auth/roleLabels';

function serviceClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

// DIP-FP-192-web: resolves the tenant's role_catalog once (small, bounded
// list) into a lookup map, rather than a per-row query per member/invitation.
// Falls back to the existing ROLE_LABELS[role] map only when
// role_catalog_entry_id is null or doesn't resolve — defensive, not the
// normal path (every member/invitation gets a role_catalog_entry_id set at
// write time going forward, and the migration backfilled every existing row).
async function buildRoleDisplayNameMap(tenantId: string): Promise<Map<string, string>> {
  const entries = await listRoleCatalog(tenantId);
  return new Map(entries.map(e => [e.id, e.name]));
}

function resolveRoleDisplayName(
  role: string,
  roleCatalogEntryId: string | null,
  nameMap: Map<string, string>
): string {
  if (roleCatalogEntryId) {
    const name = nameMap.get(roleCatalogEntryId);
    if (name) return name;
  }
  return ROLE_LABELS[role as keyof typeof ROLE_LABELS] ?? role;
}

// DIP-FP-113-web: kept in sync with src/lib/auth/middleware.ts's Role type.
type MemberRoleValue =
  | 'ADMIN'
  | 'LEADER'
  | 'MEMBER'
  | 'SR_COORDINATOR'
  | 'COORDINATOR'
  | 'COMMUNITY_SERVANT'
  | 'PASTORAL_LEADER';

export interface CreateMemberInput {
  tenantId: string;
  userId: string;
  email: string;
  firstName: string;
  lastName: string;
  role: MemberRoleValue;
  // DIP-FP-192-web: optional — createMember() has no UI caller today (FP-69's
  // POST /api/members isn't wired to any admin form), so this can't be made
  // required without a breaking change to a currently-unreachable path.
  roleCatalogEntryId?: string;
}

export interface UpdateMemberInput {
  firstName?: string;
  lastName?: string;
  role?: MemberRoleValue;
  // DIP-FP-192-web: when provided, the caller (app/api/members/route.ts) has
  // already resolved `role` from this entry's tier server-side — see
  // updateMemberRole() below, which is what MemberEditForm.tsx now calls.
  roleCatalogEntryId?: string;
}

// FP-293: member emails are never selected here (the app shows names only), and user_id is
// not selected either (no reader of it on these results). The Invitations page is the one
// place an email is shown.
//
// includeDeleted defaults to false for existing callers (event target/food-assignment
// pickers etc., which should only ever offer active members). FP-69's Member List needs
// both active and deactivated members to display a status column, so it passes true.
export async function listMembers(tenantId: string, includeDeleted = false) {
  let q = serviceClient()
    .from('members')
    .select('id, first_name, last_name, role, role_catalog_entry_id, deleted_at, created_at')
    .eq('tenant_id', tenantId)
    .order('created_at', { ascending: true });

  if (!includeDeleted) q = q.is('deleted_at', null);

  const { data, error } = await q;
  if (error) throw error;

  const nameMap = await buildRoleDisplayNameMap(tenantId);
  return (data ?? []).map(m => ({
    ...m,
    role_display_name: resolveRoleDisplayName(m.role, m.role_catalog_entry_id, nameMap),
  }));
}

// FP-69/FP-72: Edit-screen prefill — same tenant-scoping pattern as listMembers, single row.
export async function getMemberById(id: string, tenantId: string) {
  const { data, error } = await serviceClient()
    .from('members')
    .select('id, first_name, last_name, role, role_catalog_entry_id, deleted_at, created_at')
    .eq('id', id)
    .eq('tenant_id', tenantId)
    .single();

  if (error || !data) {
    const err = new Error('Member not found for this tenant') as Error & { code: string };
    err.code = 'NOT_FOUND_IN_TENANT';
    throw err;
  }

  const nameMap = await buildRoleDisplayNameMap(tenantId);
  return { ...data, role_display_name: resolveRoleDisplayName(data.role, data.role_catalog_entry_id, nameMap) };
}

export async function createMember(input: CreateMemberInput) {
  const { data, error } = await serviceClient()
    .from('members')
    .insert({
      tenant_id: input.tenantId,
      user_id: input.userId,
      email: input.email,
      first_name: input.firstName,
      last_name: input.lastName,
      role: input.role,
      role_catalog_entry_id: input.roleCatalogEntryId ?? null,
    })
    .select('id, email, first_name, last_name, role, role_catalog_entry_id, created_at')
    .single();

  if (error) {
    if (error.code === '23505') {
      const err = new Error('Email already active for this tenant') as Error & { code: string };
      err.code = 'DUPLICATE_EMAIL';
      throw err;
    }
    throw error;
  }
  return data;
}

// DIP-FP-113-adj-2: role edits from this endpoint previously only updated the
// members row — the viewer's JWT app_metadata.role (what every RLS policy and
// requireRole() check actually reads) stayed stale until their next natural
// token refresh. Syncing it here follows the exact same get-then-merge-then-
// write pattern already used by invitation.service.ts and
// registration.service.ts, so tenant_id/member_id/group_id already set on the
// auth user are preserved rather than clobbered.
export async function updateMember(id: string, tenantId: string, input: UpdateMemberInput) {
  const update: Record<string, unknown> = {};
  if (input.firstName !== undefined) update.first_name = input.firstName;
  if (input.lastName !== undefined) update.last_name = input.lastName;

  // DIP-FP-192-web: roleCatalogEntryId is the new normal path — the server
  // (not the client) derives the generic tier `role` value from the entry's
  // tier, never trusting a client-supplied role string alongside it. Plain
  // `role` (no roleCatalogEntryId) stays supported for any other caller.
  let effectiveRole: string | undefined = input.role;
  if (input.roleCatalogEntryId !== undefined) {
    const entry = await getRoleCatalogEntryById(input.roleCatalogEntryId, tenantId);
    effectiveRole = entry.tier;
    update.role_catalog_entry_id = input.roleCatalogEntryId;
    update.role = entry.tier;
  } else if (input.role !== undefined) {
    update.role = input.role;
  }

  const db = serviceClient();

  const { data, error } = await db
    .from('members')
    .update(update)
    .eq('id', id)
    .eq('tenant_id', tenantId)
    .is('deleted_at', null)
    .select('id, user_id, first_name, last_name, role, role_catalog_entry_id')
    .single();

  // PGRST116 = PostgREST "no rows returned" for .single() — a nonexistent id, a foreign-tenant
  // id, or an already-deactivated member all land here previously as a raw 500; now mapped
  // to the canonical NOT_FOUND_IN_TENANT so the route can return a proper 404.
  if (error) {
    if (error.code === 'PGRST116') {
      const err = new Error('Member not found for this tenant') as Error & { code: string };
      err.code = 'NOT_FOUND_IN_TENANT';
      throw err;
    }
    // FP-258: block_last_admin_removal_or_demotion() — the role change would leave the
    // community with no Administrator. Plain message, never the raw database text.
    if (error.code === 'FP409') {
      const err = new Error(LAST_ADMIN_DEMOTION_MESSAGE) as Error & { code: string; lastAdmin: boolean };
      err.code = 'INVALID_STATE_TRANSITION';
      err.lastAdmin = true;
      throw err;
    }
    throw error;
  }

  if (effectiveRole !== undefined) {
    const { data: userData, error: getUserError } = await db.auth.admin.getUserById(data.user_id);
    if (getUserError || !userData?.user) {
      const err = new Error('Member updated but role metadata sync failed: could not load auth user') as Error & { code: string };
      err.code = 'METADATA_WRITE_FAILED';
      throw err;
    }
    const existingMeta = userData.user.app_metadata as Record<string, unknown>;
    const { error: metaError } = await db.auth.admin.updateUserById(data.user_id, {
      app_metadata: { ...existingMeta, role: effectiveRole },
    });
    if (metaError) {
      const err = new Error(`Member updated but role metadata sync failed: ${metaError.message}`) as Error & { code: string };
      err.code = 'METADATA_WRITE_FAILED';
      throw err;
    }
  }

  const nameMap = await buildRoleDisplayNameMap(tenantId);
  const { user_id: _userId, ...memberWithoutUserId } = data;
  return {
    ...memberWithoutUserId,
    role_display_name: resolveRoleDisplayName(data.role, data.role_catalog_entry_id, nameMap),
  };
}

export interface UpdateMyProfileInput {
  firstName?: string;
  lastName?: string;
  gender?: 'MALE' | 'FEMALE';
  maritalStatus?: 'SINGLE' | 'MARRIED' | 'WIDOWED' | 'DIVORCED' | 'SEPARATED';
}

// FP-112: self-service profile read — same five fields complete_registration() collects,
// plus the member's own group memberships (folded in here rather than a second endpoint,
// same "one purpose-built response" pattern as reminder-context).
export async function getMyProfile(memberId: string, tenantId: string) {
  const db = serviceClient();

  const { data: member, error } = await db
    .from('members')
    .select('id, first_name, last_name, email, role, role_catalog_entry_id, gender, marital_status')
    .eq('id', memberId)
    .eq('tenant_id', tenantId)
    .single();

  if (error || !member) {
    const err = new Error('Member not found for this tenant') as Error & { code: string };
    err.code = 'NOT_FOUND_IN_TENANT';
    throw err;
  }

  // DIP-FP-192-web: resolved here so UserAvatarMenu.tsx (via the admin shell
  // layout) shows this member's actual catalog title, not just their
  // generic tier.
  const nameMap = await buildRoleDisplayNameMap(tenantId);
  const roleDisplayName = resolveRoleDisplayName(member.role, member.role_catalog_entry_id, nameMap);

  const { data: assignmentRows, error: assignmentsError } = await db
    .from('assignments')
    .select('groups!assignments_group_id_fkey (id, name)')
    .eq('tenant_id', tenantId)
    .eq('member_id', memberId)
    .eq('assignment_type', 'GROUP')
    .is('deleted_at', null);

  if (assignmentsError) throw assignmentsError;

  const groups = (assignmentRows ?? []).map((row: Record<string, unknown>) => {
    const group = row.groups as { id: string; name: string } | { id: string; name: string }[] | null;
    return Array.isArray(group) ? group[0] : group;
  }).filter((g): g is { id: string; name: string } => g != null);

  return { ...member, role_display_name: roleDisplayName, groups };
}

// FP-112: application-layer enforcement of the members_update_self RLS policy's documented
// intent — only these five fields are ever accepted, mirroring exactly what
// complete_registration()/update_registration()'s own validation already enforces.
export async function updateMyProfile(memberId: string, tenantId: string, input: UpdateMyProfileInput) {
  if (input.gender !== undefined && !['MALE', 'FEMALE'].includes(input.gender)) {
    const err = new Error('gender must be MALE or FEMALE') as Error & { code: string };
    err.code = 'INVALID_VALUE';
    throw err;
  }
  if (input.maritalStatus !== undefined && !['SINGLE', 'MARRIED', 'WIDOWED', 'DIVORCED', 'SEPARATED'].includes(input.maritalStatus)) {
    const err = new Error('maritalStatus must be SINGLE, MARRIED, WIDOWED, DIVORCED, or SEPARATED') as Error & { code: string };
    err.code = 'INVALID_VALUE';
    throw err;
  }

  const update: Record<string, unknown> = {};
  if (input.firstName !== undefined) update.first_name = input.firstName;
  if (input.lastName !== undefined) update.last_name = input.lastName;
  if (input.gender !== undefined) update.gender = input.gender;
  if (input.maritalStatus !== undefined) update.marital_status = input.maritalStatus;

  // FP-254: an older phone build may still send birthdate; it is never read, so a body with nothing
  // else in it leaves nothing to update. Return the current row instead of sending an empty update.
  const columns = 'id, first_name, last_name, email, gender, marital_status';
  const members = serviceClient().from('members');
  const { data, error } = await (Object.keys(update).length === 0
    ? members.select(columns)
    : members.update(update).select(columns))
    .eq('id', memberId)
    .eq('tenant_id', tenantId)
    .is('deleted_at', null)
    .single();

  if (error) {
    if (error.code === 'PGRST116') {
      const err = new Error('Member not found for this tenant') as Error & { code: string };
      err.code = 'NOT_FOUND_IN_TENANT';
      throw err;
    }
    throw error;
  }
  return data;
}

// FP-235: removing a member — for ANY reason — deletes their login and identifying
// details, but keeps the members row and its primary key so records in other tables
// (attendance, RSVPs, answers, talk completions, assignments) are never orphaned and
// keep counting in organization statistics. ONE shared routine serves both the admin
// Remove action (DEACTIVATED) and the in-app account deletion (SELF_DELETED):
//
//   1. remove_member() (20261004000078) in ONE transaction: a single UPDATE of the
//      members row (deleted_at, placeholder email, 'Deactivated User' / 'Self-deleted
//      User' name; birthdate, gender and marital status all CLEARED to NULL (FP-255))
//      so the three guard triggers and the FP-234 prune
//      trigger fire on it, plus scrubbing of the person's invitation rows. A rejecting
//      guard aborts everything, so a guard rejection never deletes anyone's login.
//   2. Only then auth.admin.deleteUser(user_id), which frees the email so the person
//      can be re-invited as a brand-new member.
//   3. FP-255: only after the login is gone (or was already gone), clear members.user_id
//      with clear_removed_member_login_link(). Until then user_id stays on the row, so a
//      failed login deletion can be retried.
//
// Retryable: calling it again for a member that is already removed finishes whatever
// is left (scrubs details a pre-FP-235 deactivation kept, deletes a login that is still
// there) instead of returning NOT_FOUND_IN_TENANT.
export type RemoveMemberReason = 'SELF_DELETED' | 'DEACTIVATED';

// FP-258: error thrown for a blocked removal. Carries every block (counts > 0 are the real
// ones) and a plain `message`; the API routes turn it into the 409 body.
type RemovalBlockedError = Error & { code: string } & RemovalBlockers;

function removalBlockedError(blockers: RemovalBlockers, audience: RemovalAudience): RemovalBlockedError {
  const err = new Error(blockersMessage(blockers, audience)) as RemovalBlockedError;
  err.code = 'INVALID_STATE_TRANSITION';
  err.assignedMemberCount = blockers.assignedMemberCount;
  err.ownedGroupCount = blockers.ownedGroupCount;
  err.ownedEventCount = blockers.ownedEventCount;
  err.lastAdmin = blockers.lastAdmin;
  return err;
}

// FP-74 / FP-146 / FP-161-2 / FP-258 guard-trigger mapping — the BACKSTOP for a race between
// the member_removal_blockers() pre-check and the update: code === 'P0001' (Postgres's generic
// "raised exception" SQLSTATE) plus a message-substring match, or FP409 for the last-Admin
// trigger, mapped to INVALID_STATE_TRANSITION with the affected count parsed out of the
// trigger's own message. The `message` sent to clients is always the plain sentence, never the
// raw database text. The substrings and the triggers' RAISE EXCEPTION texts (20261004000079,
// 20260719000049, 20260720000052, 20261119000086) must always change together, or the removal
// block silently stops matching.
function mapRemoveMemberError(error: { code?: string; message?: string }, audience: RemovalAudience): never {
  const none: RemovalBlockers = { assignedMemberCount: 0, ownedGroupCount: 0, ownedEventCount: 0, lastAdmin: false };
  if (error.code === 'FP409' && error.message?.includes('LAST_ADMIN')) {
    throw removalBlockedError({ ...none, lastAdmin: true }, audience);
  }
  if (error.code === 'P0001' && error.message?.includes('still assigned as Assigned Leader')) {
    const match = error.message.match(/to (\d+) member/);
    throw removalBlockedError({ ...none, assignedMemberCount: match ? parseInt(match[1], 10) : 1 }, audience);
  }
  // Matched on 'group(s)' specifically (not just 'still owns') since the event-ownership
  // guard's message also contains 'still owns'.
  if (error.code === 'P0001' && error.message?.includes('still owns') && error.message?.includes('group(s)')) {
    const match = error.message.match(/owns (\d+) group/);
    throw removalBlockedError({ ...none, ownedGroupCount: match ? parseInt(match[1], 10) : 1 }, audience);
  }
  if (error.code === 'P0001' && error.message?.includes('still owns') && error.message?.includes('event(s)')) {
    const match = error.message.match(/owns (\d+) event/);
    throw removalBlockedError({ ...none, ownedEventCount: match ? parseInt(match[1], 10) : 1 }, audience);
  }
  if (error.code === 'FP404') {
    const err = new Error('Member not found for this tenant') as Error & { code: string };
    err.code = 'NOT_FOUND_IN_TENANT';
    throw err;
  }
  throw error;
}

export async function removeMember(memberId: string, tenantId: string, reason: RemoveMemberReason): Promise<void> {
  const db = serviceClient();
  const audience: RemovalAudience = reason === 'SELF_DELETED' ? 'self' : 'admin';

  // FP-258: check EVERY reason up front (read-only), so the caller hears all of them at once.
  // The remove_member() guards below stay as the backstop for a race.
  const { data: pre, error: preError } = await db.rpc('member_removal_blockers', {
    p_tenant_id: tenantId,
    p_member_id: memberId,
  });
  if (preError) throw preError;
  const row = (Array.isArray(pre) ? pre[0] : pre) as
    | { assigned_member_count: number; owned_group_count: number; owned_event_count: number; is_last_admin: boolean }
    | undefined;
  if (row) {
    const blockers: RemovalBlockers = {
      assignedMemberCount: row.assigned_member_count ?? 0,
      ownedGroupCount: row.owned_group_count ?? 0,
      ownedEventCount: row.owned_event_count ?? 0,
      lastAdmin: row.is_last_admin === true,
    };
    if (hasBlockers(blockers)) throw removalBlockedError(blockers, audience);
  }

  const { data, error } = await db.rpc('remove_member', {
    p_tenant_id: tenantId,
    p_member_id: memberId,
    p_reason: reason,
  });
  if (error) mapRemoveMemberError(error, audience);

  const userId = data as string | null;
  if (!userId) return;

  // The record is already scrubbed and (since every API call checks deleted_at IS NULL)
  // the person is already locked out; a failure here only leaves a stray login, which is
  // why it is reported distinctly and why calling remove again completes it. A login that
  // is already gone (an earlier in-app delete, or a retry) counts as success.
  const { error: deleteAuthError } = await db.auth.admin.deleteUser(userId);
  if (deleteAuthError) {
    const e = deleteAuthError as { status?: number; code?: string; message: string };
    if (!(e.status === 404 || e.code === 'user_not_found')) {
      const err = new Error(`Member removed but the Auth identity could not be deleted: ${deleteAuthError.message}`) as Error & { code: string };
      err.code = 'AUTH_DELETE_FAILED';
      throw err;
    }
  }

  // FP-255: the login is gone, so the leftover link on the anonymous shell can go too.
  // If this fails the person is already locked out and has no login; pressing Remove
  // again finishes it (remove_member() returns the same id, deleteUser reports 404).
  const { error: clearError } = await db.rpc('clear_removed_member_login_link', {
    p_tenant_id: tenantId,
    p_member_id: memberId,
  });
  if (clearError) {
    const err = new Error('Member removed and the login deleted, but the leftover login link could not be cleared. Try Remove again.') as Error & { code: string };
    err.code = 'LOGIN_LINK_CLEAR_FAILED';
    throw err;
  }
}

// Admin Remove (DELETE /api/members?id=). Kept under its old name for existing callers.
export async function softDeleteMember(id: string, tenantId: string) {
  await removeMember(id, tenantId, 'DEACTIVATED');
}

// DIP-FP-187-web / FP-235: self-service account deletion — same routine, labelled
// 'Self-deleted User'. userId is accepted for the existing call signature; the login to
// delete is read from the member row inside remove_member().
export async function deleteOwnAccount(_userId: string, tenantId: string, memberId: string): Promise<void> {
  await removeMember(memberId, tenantId, 'SELF_DELETED');
}
