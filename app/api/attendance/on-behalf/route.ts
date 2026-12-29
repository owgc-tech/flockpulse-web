import { NextRequest, NextResponse } from 'next/server';
import { withAuth, requireRole, errorResponse } from '@/src/lib/auth/middleware';
import { recordAttendanceOnBehalf } from '@/src/features/attendance-on-behalf/attendance-on-behalf.service';

// POST /api/attendance/on-behalf — FP-334: a Leader (assigned members) or Admin-tier user (any
// member) records attendance for a member who cannot self-report. Writes the official attendance
// row (confirmation_type 'leader_on_behalf'); the self-report table is not touched.
// Body: { event_id, member_id, attendance_status: 'ATTENDED' | 'DID_NOT_ATTEND', reason? }.
// Tenant and actor come from the token, never the body.
export async function POST(req: NextRequest) {
  return withAuth(req, requireRole('LEADER')(async (_, ctx) => {
    const body = await req.json().catch(() => null);
    try {
      const result = await recordAttendanceOnBehalf(ctx.tenantId, ctx.memberId, ctx.role, body);
      return NextResponse.json({ data: result }, { status: 200 });
    } catch (err: unknown) {
      const code = (err as { code?: string }).code;
      const message = (err as Error).message;
      if (code === 'VALIDATION_ERROR') return errorResponse('VALIDATION_ERROR', message, 400);
      if (code === 'NOT_FOUND') return errorResponse('NOT_FOUND', message, 404);
      if (code === 'FORBIDDEN_SCOPE') return errorResponse('FORBIDDEN_SCOPE', message, 403);
      if (code === 'ATTENDANCE_NOT_OPEN') return errorResponse('ATTENDANCE_NOT_OPEN', message, 422);
      if (code === 'SELF_REPORT_NOT_OPEN') return errorResponse('SELF_REPORT_NOT_OPEN', message, 422);
      if (code === 'CONFIRMATION_NOT_ALLOWED') return errorResponse('CONFIRMATION_NOT_ALLOWED', message, 422);
      throw err;
    }
  }));
}
