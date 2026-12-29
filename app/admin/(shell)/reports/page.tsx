import { redirect } from 'next/navigation';
import { createSupabaseServerClient } from '@/src/lib/supabase/server';
import { listMembers } from '@/src/features/members/service';
import { listGroups } from '@/src/features/groups/service';
import { listEventOptions } from '@/src/features/events/service';
import { listEventTypes } from '@/src/features/event-types/event-type.service';
import { getTenantSettings } from '@/src/features/tenant/service';
import { isLeaderTierOrAbove, type Role } from '@/src/lib/auth/middleware';
import { REPORT_KEYS, type ReportKey } from '@/src/features/reports/reportExport';
import ReportsBrowser from './ReportsBrowser';

// FP-320: one Reports page. ?report= picks the report shown first (the old
// /admin/reports/rsvp and /admin/reports/attendance URLs redirect here).
export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<{ report?: string }>;
}) {
  const supabase = await createSupabaseServerClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) redirect('/login');

  const tenantId = user.app_metadata?.tenant_id as string | undefined;
  const role = user.app_metadata?.role as Role | undefined;
  const token = (await supabase.auth.getSession()).data.session?.access_token;

  // STORY-9.1 / 9.2: read-accessible to Leader-tier — RBAC scoping to assigned
  // members happens server-side in report.service.ts, not by hiding the page.
  if (!tenantId || !role || !isLeaderTierOrAbove(role) || !token) redirect('/login');

  const { report } = await searchParams;
  const initialReport: ReportKey = REPORT_KEYS.includes(report as ReportKey) ? (report as ReportKey) : 'rsvp';

  const [members, groups, events, eventTypes] = await Promise.all([
    listMembers(tenantId),
    listGroups(tenantId),
    listEventOptions(tenantId),
    listEventTypes(tenantId),
  ]);

  // Non-fatal: if the settings call fails, dates fall back to the platform default zone.
  let timeZone = 'America/Toronto';
  try {
    timeZone = (await getTenantSettings(tenantId)).timezone || timeZone;
  } catch {
    console.error('reports page: tenant timezone lookup failed, using the default');
  }

  const eventOptions = (events ?? []).map((e) => ({ id: e.id, name: e.name, start_datetime: e.start_datetime }));
  const groupOptions = (groups ?? []).map((g) => ({ id: g.id as string, name: g.name as string }));
  const eventTypeOptions = (eventTypes ?? []).map((et) => ({ id: et.id, name: et.name }));

  return (
    <div className="flex flex-col">
      <div className="border-b border-zinc-200 px-6 py-4 dark:border-zinc-800">
        <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-50">Reports</h1>
        <p className="mt-0.5 text-sm text-zinc-500 dark:text-zinc-400">
          Choose a report, run it, and export what you see as CSV.
        </p>
      </div>

      <div className="p-6">
        <ReportsBrowser
          events={eventOptions}
          groups={groupOptions}
          members={members ?? []}
          eventTypes={eventTypeOptions}
          timeZone={timeZone}
          token={token}
          initialReport={initialReport}
        />
      </div>
    </div>
  );
}
