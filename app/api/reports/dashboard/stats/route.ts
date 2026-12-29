import { NextRequest, NextResponse } from 'next/server';
import { withAuth, errorResponse } from '@/src/lib/auth/middleware';
import { getDashboardStats } from '@/src/features/reports/report.service';

// GET /api/reports/dashboard/stats?event_id=... — the mobile Dashboard
// tab's three stat cards (attendance, RSVP, rating + anonymized feedback — read from
// event_feedback, which has no author; FP-257)
// for a single event. Open to every authenticated role — getDashboardStats()
// itself validates the event is tenant-scoped and, for non-Admin-tier
// callers, that the caller is actually invited to it (event_attendees).
//
// DIP-FP-197-web: for Announcement-type events, the response carries an
// `announcement` acknowledgement summary instead — `attendance`/`rsvp`/
// `rating` are omitted entirely rather than returned as meaningless zeros.
// No branching needed here; getDashboardStats() decides which shape to
// return and this route passes either through unchanged.
export async function GET(req: NextRequest) {
  return withAuth(req, async (_, ctx) => {
    const eventId = req.nextUrl.searchParams.get('event_id');
    if (!eventId) return errorResponse('MISSING_PARAM', 'event_id query param required', 400);

    try {
      // FP-333: include_hidden=true only has an effect for Admin tier; everyone else gets the
      // default response (no error, nothing extra).
      const includeHidden = req.nextUrl.searchParams.get('include_hidden') === 'true';
      const stats = await getDashboardStats(ctx.tenantId, ctx.memberId, ctx.role, eventId, { includeHidden });
      return NextResponse.json({ data: stats });
    } catch (err: unknown) {
      const code = (err as { code?: string }).code;
      if (code === 'NOT_FOUND_IN_TENANT') {
        return errorResponse('NOT_FOUND_IN_TENANT', (err as Error).message, 404);
      }
      if (code === 'FORBIDDEN_SCOPE') {
        return errorResponse('FORBIDDEN_SCOPE', (err as Error).message, 403);
      }
      throw err;
    }
  });
}
