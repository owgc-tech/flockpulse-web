'use server';

import { createClient } from '@supabase/supabase-js';
import { inviteMember } from '@/src/features/invitations/invitation.service';
import { isAdminTier, isLeaderTierOrAbove, type Role } from '@/src/lib/auth/middleware';

// Resolve the caller's tenantId, memberId and tier from their JWT. FP-338: Leader tier and
// above may send invitations; whether the caller is Admin tier decides which roles they may
// invite (inviteMember() enforces it).
async function getInviterContext(token: string): Promise<{ tenantId: string; memberId: string; callerIsAdminTier: boolean } | null> {
  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  );
  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) return null;

  const tenantId = user.app_metadata?.tenant_id as string | undefined;
  const memberId = user.app_metadata?.member_id as string | undefined;
  const role = user.app_metadata?.role as Role | undefined;

  if (!tenantId || !memberId || !role || !isLeaderTierOrAbove(role)) return null;
  return { tenantId, memberId, callerIsAdminTier: isAdminTier(role) };
}

export interface InviteActionState {
  success?: boolean;
  invitationId?: string;
  error?: string;
  // DIP-FP-196-web: set when the invitation and Auth identity were created
  // successfully but the email itself failed to send (e.g. Mailtrap
  // credentials not configured) — a genuine partial success, not a failure
  // to retry from scratch.
  warning?: string;
}

export async function sendInviteAction(
  token: string,
  _prev: InviteActionState,
  formData: FormData
): Promise<InviteActionState> {
  const ctx = await getInviterContext(token);
  if (!ctx) return { error: 'Unauthorized' };

  const email = formData.get('email') as string;
  // DIP-FP-192-web: the form now submits the picked role_catalog entry's id,
  // not a role literal — inviteMember() resolves the tier (and rejects a
  // missing/cross-tenant id) server-side. The old VALID_INVITE_ROLES
  // hardcoded-7-literal allowlist is gone; validating a UUID format here
  // would just duplicate what inviteMember()'s own tenant-scoped lookup
  // already enforces authoritatively.
  const roleCatalogEntryId = formData.get('roleCatalogEntryId') as string;
  const groupId = (formData.get('groupId') as string) || null;

  if (!email || !email.includes('@')) return { error: 'A valid email is required' };
  if (!roleCatalogEntryId) return { error: 'A role is required' };

  try {
    const redirectTo = `${process.env.NEXT_PUBLIC_SITE_URL}/register/set-password`;
    const invitation = await inviteMember(ctx.tenantId, ctx.memberId, { email, roleCatalogEntryId, groupId, redirectTo, callerIsAdminTier: ctx.callerIsAdminTier });
    return { success: true, invitationId: invitation.id };
  } catch (err: unknown) {
    const code = (err as { code?: string }).code;
    if (code === 'FORBIDDEN_SCOPE') return { error: 'You can invite Member and Leader roles only.' };
    if (code === 'DUPLICATE_INVITE') return { error: `A pending invite for ${email} already exists` };
    if (code === 'INVITE_FAILED') return { error: `Could not send invite: ${(err as Error).message}` };
    if (code === 'NOT_FOUND') return { error: 'Invalid role selected' };
    if (code === 'EMAIL_SEND_FAILED') {
      return {
        success: true,
        invitationId: (err as { invitationId?: string }).invitationId,
        warning: (err as Error).message,
      };
    }
    return { error: 'An unexpected error occurred. Please try again.' };
  }
}
