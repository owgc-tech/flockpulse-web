import { NextRequest, NextResponse } from 'next/server';
import { withAuth, requireRole, errorResponse, isAdminTier } from '@/src/lib/auth/middleware';
import { revokeInvitation } from '@/src/features/invitations/invitation.service';

// FP-338: a Leader may revoke too, but only an invitation they sent (checked in the service).
const requireLeader = requireRole('LEADER');

// POST /api/invitations/[id]/revoke — Admin tier revokes any PENDING invitation; a Leader only their own.
// Auth user is deleted before the DB row is updated — see service layer for ordering rationale.
export const POST = (req: NextRequest, { params }: { params: Promise<{ id: string }> }) =>
  withAuth(req, requireLeader(async (_req, ctx) => {
    const { id } = await params;
    if (!id) return errorResponse('MISSING_PARAM', 'Invitation id required', 400);

    try {
      await revokeInvitation(ctx.tenantId, ctx.memberId, id, isAdminTier(ctx.role));
      return NextResponse.json({ data: { id, status: 'REVOKED' } });
    } catch (err: unknown) {
      const code = (err as { code?: string }).code;
      if (code === 'FORBIDDEN_SCOPE') return errorResponse('FORBIDDEN_SCOPE', 'You can revoke only invitations you sent.', 403);
      if (code === 'NOT_FOUND') return errorResponse('NOT_FOUND', (err as Error).message, 404);
      if (code === 'NOT_PENDING') return errorResponse('NOT_PENDING', (err as Error).message, 409);
      if (code === 'DELETE_USER_FAILED') return errorResponse('DELETE_USER_FAILED', (err as Error).message, 502);
      return errorResponse('REVOKE_FAILED', (err as Error).message, 500);
    }
  }));
