import { NextRequest, NextResponse } from 'next/server';
import { withAuth, requireRole, errorResponse } from '@/src/lib/auth/middleware';
import { getGroupMembers } from '@/src/features/assignments/service';

// GET /api/groups/:id/members — read-only, tenant-scoped, Admin only (FP-293: it used to be open
// to every role). Names only, no emails. Add/remove goes
// through the existing POST/DELETE /api/assignments directly — no new write path, per
// FP-71's AC.
export const GET = (req: NextRequest, { params }: { params: Promise<{ id: string }> }) =>
  withAuth(req, requireRole('ADMIN')(async (_, ctx) => {
    const { id } = await params;
    if (!id) return errorResponse('MISSING_PARAM', 'Group id required', 400);

    const members = await getGroupMembers(id, ctx.tenantId, true); // FP-235: per-person screen — no removed members
    return NextResponse.json({ data: members });
  }));
