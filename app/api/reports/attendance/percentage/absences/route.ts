import { NextRequest, NextResponse } from 'next/server';
import { withAuth, requireRole, errorResponse } from '@/src/lib/auth/middleware';
import { getAbsenceDetailsForMember } from '@/src/features/reports/report.service';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// GET /api/reports/attendance/percentage/absences?member_id=&date_from=&date_to=&event_type_id=...
//
// FP-322: the absences behind one member's Absent number (event date, event name, reason).
// Same RBAC as the other report routes: LEADER-tier or above; a Leader may only ask about their
// assigned members (FORBIDDEN_SCOPE otherwise). Reasons are personal text: never logged here,
// never written to the audit log, and the response is not cacheable.
export async function GET(req: NextRequest) {
  return withAuth(req, requireRole('LEADER')(async (_, ctx) => {
    const memberId = req.nextUrl.searchParams.get('member_id');
    const dateFrom = req.nextUrl.searchParams.get('date_from');
    const dateTo = req.nextUrl.searchParams.get('date_to');
    const eventTypeIds = req.nextUrl.searchParams.getAll('event_type_id');

    if (!memberId || !UUID_RE.test(memberId)) {
      return errorResponse('VALIDATION_ERROR', 'member_id is required and must be a UUID', 400);
    }
    if (!dateFrom || !dateTo) {
      return errorResponse('VALIDATION_ERROR', 'date_from and date_to are required', 400);
    }

    try {
      const items = await getAbsenceDetailsForMember(ctx.tenantId, ctx.memberId, ctx.role, {
        memberId,
        dateFrom,
        dateTo,
        eventTypeIds: eventTypeIds.length > 0 ? eventTypeIds : undefined,
      });
      return NextResponse.json({ data: { items } }, { headers: { 'Cache-Control': 'no-store' } });
    } catch (err: unknown) {
      const code = (err as { code?: string }).code;
      if (code === 'FORBIDDEN_SCOPE' || code === 'FORBIDDEN_ROLE') {
        return errorResponse(code, (err as Error).message, 403);
      }
      if (code) return errorResponse(code, (err as Error).message, 400);
      throw err;
    }
  }));
}
