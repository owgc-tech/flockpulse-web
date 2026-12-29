import { NextRequest, NextResponse } from 'next/server';
import { withAuth, requireRole } from '@/src/lib/auth/middleware';
import { listPendingOnBehalf } from '@/src/features/attendance-on-behalf/attendance-on-behalf.service';

// GET /api/attendance/on-behalf/pending — FP-334: members a Leader (assigned) or Admin-tier user
// (anyone) can still record attendance for. Read-only. A row exists only while the event is
// COMPLETED (ended, window still open) and nothing is recorded or self-reported for the member.
export async function GET(req: NextRequest) {
  return withAuth(req, requireRole('LEADER')(async (_, ctx) => {
    const rows = await listPendingOnBehalf(ctx.tenantId, ctx.memberId, ctx.role);
    return NextResponse.json({ data: rows }, { status: 200 });
  }));
}
