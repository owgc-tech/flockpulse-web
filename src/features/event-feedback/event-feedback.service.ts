import type { Role } from '@/src/lib/auth/middleware';
import { isAdminTier } from '@/src/lib/auth/middleware';
import { callSetEventFeedbackHidden, type SetFeedbackHiddenResult } from './event-feedback.repository';

// FP-333: hide / unhide one feedback comment. Admin tier only. The route already gates on
// requireRole('ADMIN'); this re-checks (defence in depth). Feedback has no author, so nothing
// here touches a person.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function serviceError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

export async function setFeedbackHidden(
  tenantId: string,
  actorMemberId: string,
  role: Role,
  feedbackId: string,
  hidden: boolean
): Promise<SetFeedbackHiddenResult> {
  if (!isAdminTier(role)) {
    throw serviceError('FORBIDDEN_SCOPE', 'Only Admin tier can hide or unhide feedback');
  }
  if (typeof feedbackId !== 'string' || !UUID_RE.test(feedbackId)) {
    throw serviceError('VALIDATION_ERROR', 'feedbackId must be a UUID');
  }
  if (typeof hidden !== 'boolean') {
    throw serviceError('VALIDATION_ERROR', 'hidden must be true or false');
  }
  return callSetEventFeedbackHidden(tenantId, feedbackId, hidden, actorMemberId);
}
