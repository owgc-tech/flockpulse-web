import { redirect } from 'next/navigation';
import { createSupabaseServerClient } from '@/src/lib/supabase/server';
import { getTenantSettings } from '@/src/features/tenant/service';
import { getMyProfile } from '@/src/features/members/service';
import { getAcceptanceRequired } from '@/src/features/legal/acceptance.service';
import AdminSidebar from '@/src/components/admin/AdminSidebar';
import AdminNavDrawer from '@/src/components/admin/AdminNavDrawer';
import CommunityBanner from '@/src/components/admin/CommunityBanner';
import UserAvatarMenu from '@/src/components/admin/UserAvatarMenu';
import AdminFooter from '@/src/components/admin/AdminFooter';
import BillingNotice from '@/src/components/admin/BillingNotice';
import { isLeaderTierOrAbove, type Role } from '@/src/lib/auth/middleware';
import { computeBillingState, isEnforcementDisabled, type BillingState } from '@/src/features/billing/billing.state';
import { getTenantBillingRow } from '@/src/features/billing/billing.repository';
import { billingNoticeFor } from '@/src/features/billing/billing-notice';

export default async function AdminShellLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createSupabaseServerClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) redirect('/login');

  const tenantId = user.app_metadata?.tenant_id as string | undefined;
  const memberId = user.app_metadata?.member_id as string | undefined;
  const role = user.app_metadata?.role as Role | undefined;

  // DIP-FP-114-web: rank-based (Admin-tier or Leader-tier) — this is the outer
  // "can reach the shell at all" gate. Per-section exclusion (Formation/Groups/
  // Members/Restore) happens one level down, in each page's own guard.
  if (!tenantId || !role || !isLeaderTierOrAbove(role)) redirect('/login');

  // FP-254: one-time acceptance of the Terms of Service and Privacy Policy. A gate in this shell only:
  // the API routes are not blocked. If the check itself fails, do not block (logged without personal data).
  let acceptanceRequired = false;
  try {
    if (memberId) acceptanceRequired = await getAcceptanceRequired(memberId, tenantId);
  } catch {
    console.error('admin shell: acceptance check failed');
  }
  if (acceptanceRequired) redirect('/accept-terms');

  // FP-282: "access paused" notice. Fails open: if the billing lookup fails the page is shown without a notice
  // (logged with a fixed text, no ids). The API gate in withAuth is separate and unchanged.
  let state: BillingState = 'FULL';
  try {
    if (!isEnforcementDisabled({ flag: process.env.BILLING_ENFORCEMENT, vercelEnv: process.env.VERCEL_ENV })) {
      state = computeBillingState(await getTenantBillingRow(tenantId), new Date());
    }
  } catch {
    console.error('admin shell: billing lookup failed');
  }

  let settings: { name: string; logo_url: string | null; tagline: string | null } | null = null;
  try {
    settings = await getTenantSettings(tenantId);
  } catch {
    // Non-fatal: banner renders with fallbacks
  }

  let profile: Awaited<ReturnType<typeof getMyProfile>> | null = null;
  try {
    if (memberId) profile = await getMyProfile(memberId, tenantId);
  } catch {
    // Non-fatal: avatar renders with fallbacks
  }

  return (
    <div className="flex h-screen supports-[height:100dvh]:h-dvh flex-col overflow-hidden bg-zinc-50 dark:bg-black">
      <div className="relative">
        <CommunityBanner
          name={settings?.name ?? null}
          logoUrl={settings?.logo_url ?? null}
          tagline={settings?.tagline ?? null}
        />
        <div className="absolute left-3 top-1/2 z-30 -translate-y-1/2 md:hidden">
          <AdminNavDrawer role={role} />
        </div>
        <div className="absolute right-3 top-1/2 z-30 -translate-y-1/2 md:right-6">
          <UserAvatarMenu
            firstName={profile?.first_name ?? null}
            lastName={profile?.last_name ?? null}
            role={role}
            roleDisplayName={profile?.role_display_name}
            groups={profile?.groups ?? []}
          />
        </div>
      </div>
      <BillingNotice notice={billingNoticeFor(state, role)} />
      <div className="flex flex-1 overflow-hidden">
        <AdminSidebar role={role} />
        <main className="flex-1 overflow-y-auto">
          {children}
        </main>
      </div>
      <AdminFooter />
    </div>
  );
}
