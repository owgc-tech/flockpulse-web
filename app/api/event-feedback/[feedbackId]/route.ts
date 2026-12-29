import { NextRequest, NextResponse } from 'next/server';
import { withAuth, requireRole, errorResponse } from '@/src/lib/auth/middleware';
import { setFeedbackHidden } from '@/src/features/event-feedback/event-feedback.service';

// PATCH /api/event-feedback/:feedbackId — FP-333: Admin tier hides or unhides a feedback comment.
// Body: { "hidden": true | false }. Tenant and actor come from the token, never the body.
// Feedback is anonymous (FP-257): nothing here names or links a person.
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ feedbackId: string }> }
) {
  const { feedbackId } = await params;
  return withAuth(req, requireRole('ADMIN')(async (_, ctx) => {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return errorResponse('VALIDATION_ERROR', 'Request body required', 400);
    }

    try {
      const result = await setFeedbackHidden(
        ctx.tenantId, ctx.memberId, ctx.role, feedbackId, (body as { hidden?: unknown }).hidden as boolean
      );
      return NextResponse.json({ data: result }, { status: 200 });
    } catch (err: unknown) {
      const code = (err as { code?: string }).code;
      if (code === 'VALIDATION_ERROR') return errorResponse('VALIDATION_ERROR', (err as Error).message, 400);
      if (code === 'NOT_FOUND_IN_TENANT') return errorResponse('NOT_FOUND_IN_TENANT', (err as Error).message, 404);
      if (code === 'FORBIDDEN_SCOPE') return errorResponse('FORBIDDEN_SCOPE', (err as Error).message, 403);
      throw err;
    }
  }));
}
