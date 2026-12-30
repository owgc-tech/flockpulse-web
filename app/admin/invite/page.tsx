import { redirect } from 'next/navigation';
import { createSupabaseServerClient } from '@/src/lib/supabase/server';
import { listGroups } from '@/src/features/groups/service';
import { listRoleCatalog } from '@/src/features/role-catalog/role-catalog.service';
import { isAdminTier, isLeaderTierOrAbove, type Role } from '@/src/lib/auth/middleware';
import { filterRoleCatalogForInviter } from '@/src/features/invitations/invitationPermissions';
import InviteForm from './InviteForm';

// Server Component — resolves the caller's auth token and groups list,
// then passes them to the interactive InviteForm Client Component.
// Route is protected by proxy.ts (session + MFA trust) — this page only
// needs to read claims and fetch the groups list.
export default async function InvitePage() {
  const supabase = await createSupabaseServerClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) redirect('/login');

  const tenantId = user.app_metadata?.tenant_id as string | undefined;
  const role = user.app_metadata?.role as Role | undefined;
  const token = (await supabase.auth.getSession()).data.session?.access_token;

  // FP-338: Leader tier and above may send invitations. A Leader is offered Member and
  // Leader roles only (the server refuses the others anyway); Admin tier sees every role.
  if (!tenantId || !role || !isLeaderTierOrAbove(role) || !token) redirect('/login');

  const [groups, roleCatalog] = await Promise.all([
    listGroups(tenantId),
    listRoleCatalog(tenantId),
  ]);

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-zinc-50 px-4 py-16 dark:bg-black">
      <div className="w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-8 shadow-sm dark:border-zinc-800 dark:bg-zinc-950">
        <h1 className="mb-1 text-xl font-semibold text-zinc-900 dark:text-zinc-50">
          Invite a new member
        </h1>
        <p className="mb-6 text-sm text-zinc-500 dark:text-zinc-400">
          An email will be sent with a link to complete registration. Role and group are set now and cannot be changed by the registrant.
        </p>
        <InviteForm token={token} groups={groups ?? []} roleCatalog={filterRoleCatalogForInviter(roleCatalog, isAdminTier(role))} />
      </div>
    </main>
  );
}
