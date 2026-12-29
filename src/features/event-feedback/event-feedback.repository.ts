import { createClient } from '@supabase/supabase-js';

// FP-333: calls set_event_feedback_hidden() (one transaction: lock, update, audit).
// The audit entry is written inside the function from ids only.

function serviceClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

export interface SetFeedbackHiddenResult {
  id: string;
  hidden: boolean;
  changed: boolean;
}

export async function callSetEventFeedbackHidden(
  tenantId: string,
  feedbackId: string,
  hidden: boolean,
  actorMemberId: string
): Promise<SetFeedbackHiddenResult> {
  const { data, error } = await serviceClient().rpc('set_event_feedback_hidden', {
    p_tenant_id: tenantId,
    p_feedback_id: feedbackId,
    p_hidden: hidden,
    p_actor_member_id: actorMemberId,
  });

  if (error) {
    if ((error.message ?? '').includes('NOT_FOUND_IN_TENANT')) {
      const err = new Error('Feedback not found') as Error & { code: string };
      err.code = 'NOT_FOUND_IN_TENANT';
      throw err;
    }
    throw error;
  }

  const row = Array.isArray(data) ? data[0] : data;
  return { id: row.id, hidden: row.is_hidden, changed: row.changed };
}
