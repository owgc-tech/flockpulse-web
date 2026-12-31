import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/src/lib/auth/middleware';
import { getMyAttendance } from '@/src/features/my-attendance/my-attendance.service';

// GET /api/attendance/mine — DIP-FP-336-web: the caller's own attendance outcomes for events of the
// last 12 months, newest first. Read-only. Any authenticated member may call this for themselves
// (no requireRole). Tenant and member come from the token only; the route reads no query parameters
// and no body. An empty history is { data: [] }, never 204.
export async function GET(req: NextRequest) {
  return withAuth(req, async (_, ctx) => {
    const items = await getMyAttendance(ctx.tenantId, ctx.memberId);
    return NextResponse.json({ data: items });
  });
}
