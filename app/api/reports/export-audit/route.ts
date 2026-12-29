import { NextRequest, NextResponse } from 'next/server';
import { withAuth, requireRole, errorResponse } from '@/src/lib/auth/middleware';
import { validateReportExportAudit, recordReportExport } from '@/src/features/reports/reportExportAudit.service';

// POST /api/reports/export-audit  { report_key, format, row_count, filters }
//
// FP-320: one audit entry per CSV export (ids, dates and counts only, never names or reasons).
// Same access as the report routes: LEADER-tier or above. Tenant and actor come from the JWT.
export async function POST(req: NextRequest) {
  return withAuth(req, requireRole('LEADER')(async (_, ctx) => {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return errorResponse('VALIDATION_ERROR', 'Body must be valid JSON', 400);
    }

    const parsed = validateReportExportAudit(body);
    if (!parsed.ok) return errorResponse('VALIDATION_ERROR', parsed.message, 400);

    await recordReportExport(ctx.tenantId, ctx.memberId, parsed.value);
    return NextResponse.json({ data: { recorded: true } });
  }));
}
