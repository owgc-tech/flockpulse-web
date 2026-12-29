import { NextRequest, NextResponse } from 'next/server';
import { withAuth, requireRole, errorResponse } from '@/src/lib/auth/middleware';
import { getTenantSettings, updateTenantSettings } from '@/src/features/tenant/service';
import { shapeTenantSettingsForViewer } from '@/src/features/tenant/settingsShape';
import { callSetTenantFeedbackEnabled } from '@/src/features/event-feedback/event-feedback.repository';

const requireAdmin = requireRole('ADMIN');

export async function GET(req: NextRequest) {
  return withAuth(req, async (_, ctx) => {
    const settings = await getTenantSettings(ctx.tenantId);
    // FP-293: non-Admin roles get only name, logo_url and the three RSVP nudge days.
    return NextResponse.json({ data: shapeTenantSettingsForViewer(settings, ctx.role) });
  });
}

export const PATCH = (req: NextRequest) =>
  withAuth(req, requireAdmin(async (req, ctx) => {
    const body = await req.json().catch(() => null);
    if (!body) return errorResponse('INVALID_BODY', 'Request body required', 400);

    // FP-335: feedbackEnabled is a strict boolean, checked before anything is written.
    const feedbackEnabled: unknown = body.feedbackEnabled;
    if (feedbackEnabled !== undefined && typeof feedbackEnabled !== 'boolean') {
      return errorResponse('VALIDATION_ERROR', 'feedbackEnabled must be true or false', 400);
    }

    const otherFields = {
      name: body.name,
      attendanceWindowHours: body.attendanceWindowHours,
      rsvpClosureDaysDefault: body.rsvpClosureDaysDefault,
      taskAssignmentLimit: body.taskAssignmentLimit,
      rsvpNudgeDays1: body.rsvpNudgeDays1,
      rsvpNudgeDays2: body.rsvpNudgeDays2,
      rsvpNudgeDays3: body.rsvpNudgeDays3,
      inviteEmailSubject: body.inviteEmailSubject,
      inviteEmailBody: body.inviteEmailBody,
      timezone: body.timezone,
    };
    const hasOtherFields = Object.values(otherFields).some((v) => v !== undefined);

    try {
      // The existing update (and its NO_FIELDS rule) runs only when other fields are present,
      // or when nothing at all was sent. A body with only feedbackEnabled skips it.
      const settings = hasOtherFields || feedbackEnabled === undefined
        ? await updateTenantSettings(ctx.tenantId, otherFields)
        : null;

      if (feedbackEnabled !== undefined) {
        await callSetTenantFeedbackEnabled(ctx.tenantId, feedbackEnabled, ctx.memberId);
        // Re-read so the response carries the new value whichever fields were sent.
        return NextResponse.json({ data: await getTenantSettings(ctx.tenantId) });
      }
      return NextResponse.json({ data: settings });
    } catch (err: unknown) {
      const code = (err as { code?: string }).code;
      if (code === 'INVALID_VALUE') return errorResponse('INVALID_VALUE', (err as Error).message, 422);
      if (code === 'VALIDATION_ERROR') return errorResponse('VALIDATION_ERROR', (err as Error).message, 422);
      if (code === 'NO_FIELDS') return errorResponse('NO_FIELDS', (err as Error).message, 400);
      throw err;
    }
  }));
