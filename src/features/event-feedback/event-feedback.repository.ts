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

// FP-335: community switch. One transaction in the database (lock, update, audit). Returns
// true when the value changed. The audit payload is the boolean only.
export async function callSetTenantFeedbackEnabled(
  tenantId: string,
  enabled: boolean,
  actorMemberId: string
): Promise<boolean> {
  const { data, error } = await serviceClient().rpc('set_tenant_feedback_enabled', {
    p_tenant_id: tenantId,
    p_enabled: enabled,
    p_actor_member_id: actorMemberId,
  });
  if (error) {
    if ((error.message ?? '').includes('NOT_FOUND_IN_TENANT')) {
      const err = new Error('Community not found') as Error & { code: string };
      err.code = 'NOT_FOUND';
      throw err;
    }
    throw error;
  }
  return data === true;
}

// FP-335: event switch for one or many events. Every id must belong to the tenant, or the
// whole call is refused (NOT_FOUND). Returns the number of events whose value changed.
export async function callSetEventsFeedbackEnabled(
  tenantId: string,
  eventIds: string[],
  enabled: boolean,
  actorMemberId: string | null
): Promise<number> {
  if (eventIds.length === 0) return 0;
  const { data, error } = await serviceClient().rpc('set_events_feedback_enabled', {
    p_tenant_id: tenantId,
    p_event_ids: eventIds,
    p_enabled: enabled,
    p_actor_member_id: actorMemberId,
  });
  if (error) {
    if ((error.message ?? '').includes('NOT_FOUND_IN_TENANT')) {
      const err = new Error('Event not found') as Error & { code: string };
      err.code = 'NOT_FOUND';
      throw err;
    }
    throw error;
  }
  return typeof data === 'number' ? data : 0;
}

// FP-335: the community value, read once per request. Missing counts as enabled.
export async function getTenantFeedbackEnabled(tenantId: string): Promise<boolean> {
  const { data, error } = await serviceClient()
    .from('tenants')
    .select('feedback_enabled')
    .eq('id', tenantId)
    .single();
  if (error) throw error;
  return (data as { feedback_enabled: boolean | null }).feedback_enabled ?? true;
}

// FP-335: an event's own switch and whether it is an Announcement (which never has feedback).
export async function getEventFeedbackInfo(
  tenantId: string,
  eventId: string
): Promise<{ feedback_enabled: boolean; is_announcement: boolean } | null> {
  const { data, error } = await serviceClient()
    .from('events')
    .select('feedback_enabled, event_types(system_key)')
    .eq('id', eventId)
    .eq('tenant_id', tenantId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const row = data as {
    feedback_enabled: boolean | null;
    event_types: { system_key: string | null } | { system_key: string | null }[] | null;
  };
  const t = Array.isArray(row.event_types) ? row.event_types[0] : row.event_types;
  return { feedback_enabled: row.feedback_enabled ?? true, is_announcement: t?.system_key === 'ANNOUNCEMENT' };
}
