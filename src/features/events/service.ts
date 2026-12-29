import { createClient } from '@supabase/supabase-js';
import { validateTalkIdForEvent } from '@/src/features/formation/talk.service';
import { getMembersAssignedToLeader } from '@/src/features/assignments/service';
import { getTalk } from '@/src/features/formation/talk.repository';
import { getModule } from '@/src/features/formation/module.repository';
import { getCourse } from '@/src/features/formation/course.repository';
import { getTenantRsvpClosureDaysDefault } from '@/src/features/rsvps/rsvp.repository';
import { computeRsvpClosureAt } from '@/src/features/rsvps/rsvp-window';
import { getAcknowledgedAt, getAcknowledgedAtMap } from '@/src/features/announcements/announcement.repository';
import { isAdminTier, isExactlyLeaderTier, isLeaderTierOrAbove, type Role } from '@/src/lib/auth/middleware';
import type { EventListItemRow } from './event.types';
import { canChangeEventFeedbackSwitch } from '@/src/features/event-feedback/feedbackSetting';
import { callSetEventsFeedbackEnabled, getEventFeedbackInfo } from '@/src/features/event-feedback/event-feedback.repository';
import { getModifiedFieldsByEvent } from './modifiedFields';
import { listRefusedTaskNamesByEvent } from '@/src/features/tasks/refusedTasks';

function serviceClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

export async function validateEventTypeId(eventTypeId: string, tenantId: string): Promise<void> {
  const { data } = await serviceClient()
    .from('event_types')
    .select('id, deleted_at')
    .eq('id', eventTypeId)
    .eq('tenant_id', tenantId)
    .single();
  if (!data || data.deleted_at !== null) {
    const err = new Error(`event_type_id ${eventTypeId} is invalid, soft-deleted, or belongs to a different tenant`) as Error & { code: string };
    err.code = 'INVALID_TARGET';
    throw err;
  }
}

export interface MeetingResourceOption {
  id: string;
  name: string;
  join_url: string;
}

// DIP-FP-120-web: tenant-scoped list for the "Online Meeting" dropdown —
// any authenticated member can read it (GET /api/meeting-resources has no
// role restriction), so this returns every meeting_resources row for the
// tenant, no filtering.
export async function listMeetingResources(tenantId: string): Promise<MeetingResourceOption[]> {
  const { data, error } = await serviceClient()
    .from('meeting_resources')
    .select('id, name, join_url')
    .eq('tenant_id', tenantId)
    .order('name', { ascending: true });

  if (error) throw error;
  return data ?? [];
}

export interface CreateEventInput {
  tenantId: string;
  eventTypeId: string;
  name: string;
  startDatetime: string;
  endDatetime: string;
  locationName: string;
  locationAddress: string;
  target: { group_ids?: string[]; member_ids?: string[] };
  talkId?: string | null;
  onlineMeetingResourceId?: string | null;
  onlineMeetingUrl?: string | null;
  onlineMeetingPlatformLabel?: string | null;
  rsvpClosureDays?: number | null;
  // DIP-FP-191-web: only meaningful for the Announcement system type — passed
  // through as-is; insert_event_with_audit ignores it for every other type.
  announcementBody?: string | null;
  // DIP-FP-189-web: default false at the database layer — omitting this
  // preserves every existing event's behavior unchanged.
  guestsAllowed?: boolean;
  // FP-335: the event's own feedback switch. The creator is the owner, so this is always
  // allowed for them; omitted keeps the column default (true). Ignored for Announcements.
  feedbackEnabled?: boolean;
  actorRole?: Role;
  actorMemberId?: string | null;
}

// FP-335: sets events.feedback_enabled through set_events_feedback_enabled() AFTER the event is
// saved (a second call; it does not touch version or updated_at). Announcement events never
// store false. Returns the value now in effect for the event, or null when nothing was set.
async function applyEventFeedbackSwitch(
  tenantId: string, eventId: string, value: boolean, actorMemberId: string | null
): Promise<boolean | null> {
  const info = await getEventFeedbackInfo(tenantId, eventId);
  if (!info) {
    const err = new Error('Event not found') as Error & { code: string };
    err.code = 'NOT_FOUND';
    throw err;
  }
  if (info.is_announcement) return null;
  await callSetEventsFeedbackEnabled(tenantId, [eventId], value, actorMemberId);
  return value;
}

function feedbackSwitchForbidden(): Error & { code: string } {
  const err = new Error('Only the event owner or an Admin can change the feedback setting') as Error & { code: string };
  err.code = 'FORBIDDEN_SCOPE';
  return err;
}

function validateRsvpClosureDays(value: number | null | undefined): void {
  if (value === undefined || value === null) return;
  if (!Number.isInteger(value) || value < 0 || value > 90) {
    const err = new Error('rsvp_closure_days must be an integer between 0 and 90') as Error & { code: string };
    err.code = 'INVALID_VALUE';
    throw err;
  }
}

// DIP-FP-120-web: the pre-check that gives a normal double-booking attempt a
// genuinely useful message (conflicting event name/time/booker) — the
// EXCLUDE constraint itself remains the real, race-condition-free
// enforcement (see migration 20260717000040), but a raw 23P01 from that
// constraint carries no row detail, only a SQLSTATE.
export interface MeetingResourceConflict {
  eventId: string;
  eventName: string;
  startDatetime: string;
  endDatetime: string;
  bookedByName: string;
}

export async function findMeetingResourceConflict(
  tenantId: string,
  resourceId: string,
  startDatetime: string,
  endDatetime: string,
  excludeEventId?: string
): Promise<MeetingResourceConflict | null> {
  const db = serviceClient();

  let query = db
    .from('events')
    .select('id, name, start_datetime, end_datetime, members!created_by_member_id(first_name, last_name)')
    .eq('tenant_id', tenantId)
    .eq('online_meeting_resource_id', resourceId)
    .neq('status', 'CANCELLED')
    .lt('start_datetime', endDatetime)
    .gt('end_datetime', startDatetime);

  if (excludeEventId) {
    query = query.neq('id', excludeEventId);
  }

  const { data, error } = await query.limit(1);
  if (error) throw error;
  if (!data || data.length === 0) return null;

  const row = data[0] as {
    id: string;
    name: string;
    start_datetime: string;
    end_datetime: string;
    members: { first_name: string; last_name: string } | { first_name: string; last_name: string }[] | null;
  };
  const member = Array.isArray(row.members) ? row.members[0] : row.members;

  return {
    eventId: row.id,
    eventName: row.name,
    startDatetime: row.start_datetime,
    endDatetime: row.end_datetime,
    bookedByName: member ? `${member.first_name} ${member.last_name}` : 'Unknown',
  };
}

function meetingResourceConflictError(conflict: MeetingResourceConflict): Error & { code: string; conflict: MeetingResourceConflict } {
  const err = new Error(
    `This account is already booked for ${conflict.eventName} on ${conflict.startDatetime} by ${conflict.bookedByName}`
  ) as Error & { code: string; conflict: MeetingResourceConflict };
  err.code = 'MEETING_RESOURCE_CONFLICT';
  err.conflict = conflict;
  return err;
}

// The rare race-condition path: two simultaneous submissions both pass the
// pre-check, and the DB's EXCLUDE constraint (the real enforcement) rejects
// the second one at write time. No conflicting-event detail is available
// here — that's expected, not a bug to chase (see DIP Grounding Check).
function isMeetingResourceExclusionViolation(error: { code?: string }): boolean {
  return error.code === '23P01';
}

function meetingResourceRaceError(): Error & { code: string } {
  const err = new Error('This account was just booked by someone else — please try again') as Error & { code: string };
  err.code = 'MEETING_RESOURCE_CONFLICT';
  return err;
}

export async function createEvent(input: CreateEventInput) {
  if (new Date(input.endDatetime) <= new Date(input.startDatetime)) {
    const err = new Error('end_datetime must be after start_datetime') as Error & { code: string };
    err.code = 'INVALID_DATETIME';
    throw err;
  }
  validateRsvpClosureDays(input.rsvpClosureDays);

  // FP-335: the creator becomes the owner, so a caller with an actor id may set the switch;
  // without an actor id there is no owner, and only Admin tier may.
  if (input.feedbackEnabled !== undefined && typeof input.feedbackEnabled !== 'boolean') {
    const err = new Error('feedbackEnabled must be true or false') as Error & { code: string };
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  if (input.feedbackEnabled !== undefined && !canChangeEventFeedbackSwitch({
    adminTier: input.actorRole ? isAdminTier(input.actorRole) : false,
    callerMemberId: input.actorMemberId,
    ownerMemberId: input.actorMemberId,
  })) {
    throw feedbackSwitchForbidden();
  }

  // App-layer validation — defense-in-depth on top of DB triggers.
  await validateEventTypeId(input.eventTypeId, input.tenantId);
  if (input.talkId) {
    await validateTalkIdForEvent(input.talkId, input.tenantId);
  }

  // DIP-FP-120-web: pre-check gives a genuinely useful conflict message in
  // the normal case; the EXCLUDE constraint (Section 7 below) is the real,
  // race-condition-free enforcement.
  if (input.onlineMeetingResourceId) {
    const conflict = await findMeetingResourceConflict(
      input.tenantId, input.onlineMeetingResourceId, input.startDatetime, input.endDatetime
    );
    if (conflict) throw meetingResourceConflictError(conflict);
  }

  const { data, error } = await serviceClient().rpc('insert_event_with_audit', {
    p_tenant_id: input.tenantId,
    p_event_type_id: input.eventTypeId,
    p_name: input.name,
    p_start_datetime: input.startDatetime,
    p_end_datetime: input.endDatetime,
    p_location_name: input.locationName,
    p_location_address: input.locationAddress,
    p_target: input.target,
    p_talk_id: input.talkId ?? null,
    p_online_meeting_resource_id: input.onlineMeetingResourceId ?? null,
    p_online_meeting_url: input.onlineMeetingUrl ?? null,
    p_online_meeting_platform_label: input.onlineMeetingPlatformLabel ?? null,
    p_rsvp_closure_days: input.rsvpClosureDays ?? null,
    p_announcement_body: input.announcementBody ?? null,
    p_guests_allowed: input.guestsAllowed ?? false,
    p_actor_member_id: input.actorMemberId ?? null,
  });

  if (error) {
    if (isMeetingResourceExclusionViolation(error)) throw meetingResourceRaceError();
    if ((error.message ?? '').includes('ANNOUNCEMENT_MISSING_EVERYONE_GROUP')) {
      const err = new Error('This tenant has no Everyone system group to target — FP-181 must be provisioned first') as Error & { code: string };
      err.code = 'ANNOUNCEMENT_MISSING_EVERYONE_GROUP';
      throw err;
    }
    throw error;
  }

  const row = Array.isArray(data) ? data[0] : data;

  // DIP-FP-114-web: creator tracking, set via a follow-up UPDATE rather than
  // threading a new param through insert_event_with_audit() — changing that
  // RPC's RETURNS TABLE shape would require a DROP FUNCTION (Postgres doesn't
  // allow CREATE OR REPLACE to change a function's return shape), which is a
  // needlessly bigger and riskier change than one extra scoped UPDATE. Known
  // tradeoff: the RPC's own audit-log "create" snapshot (already captured
  // before this UPDATE runs) won't include created_by_member_id — acceptable
  // since no web UI surfaces audit logs today, and ownership isn't really
  // "what changed" in the event's own data anyway.
  if (input.actorMemberId) {
    // FP-161-2: owner_member_id is set alongside created_by_member_id in this same
    // follow-up UPDATE, not a second round trip — the creator is the initial owner,
    // exactly matching how create_group_with_audit() sets both created_by and
    // owner_member_id to the same actor at creation time.
    const { data: withCreator, error: creatorError } = await serviceClient()
      .from('events')
      .update({ created_by_member_id: input.actorMemberId, owner_member_id: input.actorMemberId })
      .eq('id', row.id)
      .eq('tenant_id', input.tenantId)
      .select('id, name, status, start_datetime, end_datetime, location_name, location_address, target, talk_id, online_meeting_resource_id, online_meeting_url, online_meeting_platform_label, rsvp_closure_days, announcement_body, guests_allowed, created_at, created_by_member_id, owner_member_id')
      .single();
    if (creatorError) throw creatorError;
    // FP-335: only a switch set to false needs a write (the column default is true).
    if (input.feedbackEnabled === false) {
      const applied = await applyEventFeedbackSwitch(input.tenantId, row.id, false, input.actorMemberId);
      if (applied !== null) return { ...withCreator, feedback_enabled: applied };
    }
    return withCreator;
  }

  if (input.feedbackEnabled === false) {
    const applied = await applyEventFeedbackSwitch(input.tenantId, row.id, false, null);
    if (applied !== null) return { ...row, feedback_enabled: applied };
  }
  return row;
}

// DIP-FP-114-web: scopeToOwnerMemberId mirrors updateEvent()/cancelEvent()'s
// ownership check — Leader-tier can only publish drafts they own; otherwise
// create() would be pointless (a draft only Admin-tier could ever publish).
// FP-161-2: gated on owner_member_id (transferable), not created_by_member_id
// (permanent audit history only, no longer read for permission checks).
export async function publishEvent(id: string, tenantId: string, scopeToOwnerMemberId?: string) {
  // Fetch current state to validate transition.
  const { data: event, error: fetchError } = await serviceClient()
    .from('events')
    .select('id, status, name, start_datetime, end_datetime, location_name, event_type_id, target, owner_member_id')
    .eq('id', id)
    .eq('tenant_id', tenantId)
    .single();

  if (fetchError || !event) {
    const err = new Error('Event not found') as Error & { code: string };
    err.code = 'NOT_FOUND';
    throw err;
  }

  if (scopeToOwnerMemberId && event.owner_member_id !== scopeToOwnerMemberId) {
    const err = new Error('You may only publish events you own') as Error & { code: string };
    err.code = 'FORBIDDEN_SCOPE';
    throw err;
  }

  if (event.status !== 'DRAFT') {
    const err = new Error(`Cannot publish event with status ${event.status}`) as Error & { code: string };
    err.code = 'INVALID_TRANSITION';
    throw err;
  }

  const requiredFields = ['name', 'start_datetime', 'end_datetime', 'location_name', 'event_type_id'] as const;
  for (const field of requiredFields) {
    if (!event[field]) {
      const err = new Error(`Missing required field: ${field}`) as Error & { code: string };
      err.code = 'MISSING_FIELD';
      throw err;
    }
  }

  if (new Date(event.end_datetime) <= new Date(event.start_datetime)) {
    const err = new Error('end_datetime must be after start_datetime') as Error & { code: string };
    err.code = 'INVALID_DATETIME';
    throw err;
  }

  // Transition to SCHEDULED — triggers handle_event_scheduling() for roster + notifications.
  const { data, error } = await serviceClient()
    .from('events')
    .update({ status: 'SCHEDULED', updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('tenant_id', tenantId)
    .select('id, name, status, start_datetime, end_datetime')
    .single();

  if (error) throw error;
  return data;
}

export interface UpdateEventInput {
  name?: string;
  startDatetime?: string;
  endDatetime?: string;
  locationName?: string;
  locationAddress?: string;
  target?: { group_ids?: string[]; member_ids?: string[] };
  eventTypeId?: string;
  talkId?: string | null;
  onlineMeetingResourceId?: string | null;
  onlineMeetingUrl?: string | null;
  onlineMeetingPlatformLabel?: string | null;
  rsvpClosureDays?: number | null;
  // DIP-FP-191-web: see CreateEventInput.announcementBody.
  announcementBody?: string | null;
  // DIP-FP-189-web: see CreateEventInput.guestsAllowed.
  guestsAllowed?: boolean;
  // FP-335: the event's own feedback switch. Only the event owner or Admin tier may send it
  // (FORBIDDEN_SCOPE before any write). Ignored for Announcements.
  feedbackEnabled?: boolean;
  actorRole?: Role;
  actorMemberId?: string | null;
}

// DIP-FP-114-web: scopeToOwnerMemberId, when provided (non-Admin-tier callers),
// enforces ownership — mirrors the scopeToLeaderMemberId opt-in pattern already
// established on getEventRoster() below. Omitted (Admin-tier callers) preserves
// unrestricted behavior.
// FP-161-2: gated on owner_member_id (transferable), not created_by_member_id
// (permanent audit history only, no longer read for permission checks).
export async function updateEvent(id: string, tenantId: string, input: UpdateEventInput, scopeToOwnerMemberId?: string) {
  const db = serviceClient();
  validateRsvpClosureDays(input.rsvpClosureDays);

  // Fetch current event state.
  const { data: event, error: fetchError } = await db
    .from('events')
    .select('id, status, version, talk_id, start_datetime, end_datetime, name, location_name, target, owner_member_id, online_meeting_resource_id')
    .eq('id', id)
    .eq('tenant_id', tenantId)
    .single();

  if (fetchError || !event) {
    const err = new Error('Event not found') as Error & { code: string };
    err.code = 'NOT_FOUND';
    throw err;
  }

  if (scopeToOwnerMemberId && event.owner_member_id !== scopeToOwnerMemberId) {
    const err = new Error('You may only edit events you own') as Error & { code: string };
    err.code = 'FORBIDDEN_SCOPE';
    throw err;
  }

  // FP-335: who may change the feedback switch — the event owner, or Admin tier. Checked on the
  // loaded event (tenant from the token) before any write.
  if (input.feedbackEnabled !== undefined) {
    if (typeof input.feedbackEnabled !== 'boolean') {
      const err = new Error('feedbackEnabled must be true or false') as Error & { code: string };
      err.code = 'VALIDATION_ERROR';
      throw err;
    }
    if (!canChangeEventFeedbackSwitch({
      adminTier: input.actorRole ? isAdminTier(input.actorRole) : false,
      callerMemberId: input.actorMemberId,
      ownerMemberId: event.owner_member_id,
    })) {
      throw feedbackSwitchForbidden();
    }
  }

  if (event.status === 'LOCKED' || event.status === 'CANCELLED') {
    const err = new Error(`Cannot update event with status ${event.status}`) as Error & { code: string };
    err.code = 'INVALID_STATE';
    throw err;
  }

  // DIP-FP-100-web: talk_id's immutability-after-dispatch check is removed
  // entirely (not reworked) — event_notifications, the mechanism it was
  // guarding against, no longer exists. talk_id is unconditionally editable
  // now; only the tenant-scope validation remains, unconditional, same shape
  // as validateEventTypeId's own unconditional validation just below.
  if (input.talkId !== undefined && input.talkId) {
    await validateTalkIdForEvent(input.talkId, tenantId);
  }

  // DIP-FP-131-web: reuses validateEventTypeId() as-is (previously only called
  // from createEvent). No immutability rule — there was never a deliberate
  // constraint here, just an accidental gap in update_event_with_audit()'s
  // column mapping.
  if (input.eventTypeId !== undefined) {
    await validateEventTypeId(input.eventTypeId, tenantId);
  }

  // Validate datetime ordering if either end is being changed.
  const newStart = input.startDatetime ?? event.start_datetime;
  const newEnd = input.endDatetime ?? event.end_datetime;
  if (new Date(newEnd) <= new Date(newStart)) {
    const err = new Error('end_datetime must be after start_datetime') as Error & { code: string };
    err.code = 'INVALID_DATETIME';
    throw err;
  }

  // DIP-FP-120-web: pre-check runs against the *effective* resource
  // (whichever this update leaves in place, whether or not this specific
  // request touched onlineMeetingResourceId) and the effective new
  // start/end computed above — update_event_with_audit()'s UPDATE rewrites
  // every constraint-relevant column on every call regardless of which
  // patch keys were provided, so the EXCLUDE constraint always re-validates
  // the full row; this pre-check mirrors that so a time-only edit that now
  // collides with another event's reservation still gets the detailed
  // message instead of falling through to the generic race fallback.
  const effectiveOnlineMeetingResourceId =
    input.onlineMeetingResourceId !== undefined ? input.onlineMeetingResourceId : event.online_meeting_resource_id;
  if (effectiveOnlineMeetingResourceId) {
    const conflict = await findMeetingResourceConflict(
      tenantId, effectiveOnlineMeetingResourceId, newStart, newEnd, id
    );
    if (conflict) throw meetingResourceConflictError(conflict);
  }

  // Build the patch payload for update_event_with_audit().
  const patch: Record<string, unknown> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.startDatetime !== undefined) patch.start_datetime = input.startDatetime;
  if (input.endDatetime !== undefined) patch.end_datetime = input.endDatetime;
  if (input.locationName !== undefined) patch.location_name = input.locationName;
  if (input.locationAddress !== undefined) patch.location_address = input.locationAddress;
  if (input.target !== undefined) patch.target = input.target;
  if (input.talkId !== undefined) patch.talk_id = input.talkId;
  if (input.onlineMeetingResourceId !== undefined) patch.online_meeting_resource_id = input.onlineMeetingResourceId;
  if (input.onlineMeetingUrl !== undefined) patch.online_meeting_url = input.onlineMeetingUrl;
  if (input.onlineMeetingPlatformLabel !== undefined) patch.online_meeting_platform_label = input.onlineMeetingPlatformLabel;
  if (input.rsvpClosureDays !== undefined) patch.rsvp_closure_days = input.rsvpClosureDays;
  if (input.eventTypeId !== undefined) patch.event_type_id = input.eventTypeId;
  if (input.announcementBody !== undefined) patch.announcement_body = input.announcementBody;
  if (input.guestsAllowed !== undefined) patch.guests_allowed = input.guestsAllowed;

  // FP-335: a body that changes only the feedback switch must not go through
  // update_event_with_audit() (it would bump version and mark the event as modified).
  const onlyFeedbackSwitch = input.feedbackEnabled !== undefined && Object.keys(patch).length === 0;
  const { data: updateRows, error: updateError } = onlyFeedbackSwitch
    ? { data: null, error: null }
    : await db.rpc('update_event_with_audit', {
        p_event_id: id,
        p_tenant_id: tenantId,
        p_patch: patch,
        p_actor_member_id: input.actorMemberId ?? null,
      });

  if (updateError) {
    if (isMeetingResourceExclusionViolation(updateError)) throw meetingResourceRaceError();
    if ((updateError.message ?? '').includes('ANNOUNCEMENT_MISSING_EVERYONE_GROUP')) {
      const err = new Error('This tenant has no Everyone system group to target — FP-181 must be provisioned first') as Error & { code: string };
      err.code = 'ANNOUNCEMENT_MISSING_EVERYONE_GROUP';
      throw err;
    }
    throw updateError;
  }

  let updated = Array.isArray(updateRows) ? updateRows[0] : updateRows;

  // FP-335: second call, after the event is saved. If it fails the event keeps its previous
  // switch value and the error is returned so the caller can retry.
  if (input.feedbackEnabled !== undefined) {
    const applied = await applyEventFeedbackSwitch(tenantId, id, input.feedbackEnabled, input.actorMemberId ?? null);
    if (onlyFeedbackSwitch) {
      const { data: current, error: currentError } = await db
        .from('events')
        .select('id, name, status, version, start_datetime, end_datetime, location_name, location_address, target, talk_id, guests_allowed, owner_member_id, feedback_enabled')
        .eq('id', id)
        .eq('tenant_id', tenantId)
        .single();
      if (currentError) throw currentError;
      updated = current;
    } else if (applied !== null && updated) {
      updated = { ...updated, feedback_enabled: applied };
    }
  }

  // DIP-FP-100-web: the rescheduling block (recalculating event_notifications
  // scheduled_for on timing changes) and the EVENT_UPDATE insert-per-attendee
  // block have both been removed entirely — event_notifications no longer
  // exists. Mobile's own local reminder reconciliation is the live mechanism;
  // no server-side dispatch worker for this table was ever built.

  // FP-222 editor rule: the editor must never see their own edit as "modified" — record
  // their view at the event's new version. Best-effort: never fails the edit.
  await recordEventViewBestEffort(tenantId, input.actorMemberId ?? undefined, id);
  return updated;
}

// Reuse get_event_effective_status() per row rather than reimplementing the
// DRAFT/SCHEDULED/ACTIVE/COMPLETED/LOCKED derivation logic in TypeScript.
// DIP-FP-119-web: exported so self-report.repository.ts can reuse it rather
// than duplicating status-derivation logic.
export async function attachEffectiveStatus<T extends { id: string }>(events: T[]): Promise<(T & { effective_status: string })[]> {
  const db = serviceClient();
  return Promise.all(
    events.map(async (e) => {
      const { data: effectiveStatus, error: statusError } = await db.rpc('get_event_effective_status', {
        p_event_id: e.id,
      });
      if (statusError) throw statusError;
      return { ...e, effective_status: effectiveStatus as string };
    })
  );
}

// FP-222: the same derivation as attachEffectiveStatus (the SQL get_event_effective_status
// logic, via its bulk wrapper get_events_effective_statuses), but ONE round trip for the
// whole list instead of one RPC per event — so the member event list costs a constant
// number of queries however many events it holds. Tenant-scoped, which is why it is a
// separate function: attachEffectiveStatus has no tenant argument and other callers use it.
async function attachEffectiveStatusBulk<T extends { id: string }>(tenantId: string, events: T[]): Promise<(T & { effective_status: string })[]> {
  if (events.length === 0) return [];
  const { data, error } = await serviceClient().rpc('get_events_effective_statuses', {
    p_tenant_id: tenantId,
    p_event_ids: events.map((e) => e.id),
  });
  if (error) throw error;
  const byId = new Map(((data ?? []) as { event_id: string; effective_status: string }[]).map((r) => [r.event_id, r.effective_status]));
  return events.map((e) => ({ ...e, effective_status: byId.get(e.id) as string }));
}

// FP-222-adj-1: owner_member_id is selected only to decide the Needs attention marker
// (owner or Admin); it is stripped from the rows before they are returned.
const LIST_EVENTS_COLS = 'id, name, status, owner_member_id, start_datetime, end_datetime, location_name, location_address, target, event_type_id, online_meeting_resource_id, online_meeting_url, online_meeting_platform_label, rsvp_closure_days, created_at';

export interface ListEventsOptions {
  limit?: number;
  offset?: number;
  eventTypeIds?: string[];
  // 'YYYY-MM' — matches an <input type="month"> value. Parsed as UTC month
  // boundaries; this app doesn't do per-user timezone handling anywhere else,
  // so this doesn't invent a new precedent.
  month?: string;
  // Effective status values (DRAFT/SCHEDULED/ACTIVE/COMPLETED/LOCKED/CANCELLED).
  status?: string[];
  // FP-222-adj-1: who is looking. Needed only for the Needs attention marker, which
  // is shown to Admin-tier callers and to a Leader for the events they own. Without
  // a viewer every row comes back needs_attention: false.
  viewer?: { memberId: string; role: Role };
  // FP-239: whose list this is. For a Leader-tier caller the list is limited to the events
  // they own or are invited to (list_member_visible_events); Admin tier, or no visibleTo
  // (internal use), keeps the unscoped tenant query. Events a person can open only because
  // they hold a task on them are deliberately not listed.
  visibleTo?: { memberId: string; role: Role };
}

export interface ListEventsResult<T> {
  data: T[];
  hasMore: boolean;
}

function monthRange(month: string): { start: string; end: string } {
  const [year, monthNum] = month.split('-').map(Number);
  const start = new Date(Date.UTC(year, monthNum - 1, 1));
  const end = new Date(Date.UTC(year, monthNum, 1));
  return { start: start.toISOString(), end: end.toISOString() };
}

// FP-167-1: real backend pagination + filtering for the admin Events page's
// infinite scroll, not a client-side wrapper around a full unconditional fetch.
//
// event_type_id and start_datetime (via the month filter) are real columns, so
// those are applied at the query level in all cases. effective_status is NOT a
// stored column — get_event_effective_status() derives it per-row at query time
// (DRAFT/CANCELLED pass through as-is; SCHEDULED/ACTIVE/COMPLETED/LOCKED are
// time-windowed against now() and the tenant's attendance_window_hours) — so it
// can't be filtered with a plain PostgREST .eq()/.in(). Two paths:
//   - No status filter (the common case): true DB-level LIMIT/OFFSET via
//     .range(), with an exact count so hasMore is accurate. attachEffectiveStatus
//     then only needs to compute status for the one page just fetched.
//   - Status filter present: fetch the full type/month-filtered candidate set
//     (still bounded by those query-level filters, not the whole tenant
//     unconditionally) and bulk-resolve every candidate's status in one round
//     trip via get_events_effective_statuses() (FP-121's canonical SQL
//     function — reused as-is, not a hand-rolled JS reimplementation of the
//     time-window logic that could silently drift from it), then filter and
//     slice the page window server-side. The client still only ever receives
//     one page's worth of rows, regardless of which path served it.
export async function listEvents(
  tenantId: string, options: ListEventsOptions = {}
): Promise<ListEventsResult<EventListItemRow>> {
  const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
  const offset = Math.max(options.offset ?? 0, 0);
  const db = serviceClient();

  const fromEvents = () => db
    .from('events')
    .select(LIST_EVENTS_COLS, { count: 'exact' })
    .eq('tenant_id', tenantId);
  // FP-239: a Leader-tier caller reads through list_member_visible_events (owned or invited),
  // which returns event rows, so the same type / month / order / range steps apply to it.
  const scoped = options.visibleTo && isExactlyLeaderTier(options.visibleTo.role) ? options.visibleTo : null;
  let query = scoped
    ? (db
        .rpc('list_member_visible_events', { p_tenant_id: tenantId, p_member_id: scoped.memberId }, { count: 'exact' })
        .select(LIST_EVENTS_COLS)
        .eq('tenant_id', tenantId) as unknown as ReturnType<typeof fromEvents>)
    : fromEvents();

  if (options.eventTypeIds && options.eventTypeIds.length > 0) {
    query = query.in('event_type_id', options.eventTypeIds);
  }
  if (options.month) {
    const { start, end } = monthRange(options.month);
    query = query.gte('start_datetime', start).lt('start_datetime', end);
  }
  query = query.order('start_datetime', { ascending: true });

  if (!options.status || options.status.length === 0) {
    const { data, error, count } = await query.range(offset, offset + limit - 1);
    if (error) throw error;
    // FP-222-adj-1: one bulk status lookup for the page (it was one RPC per row), so the
    // request costs the same number of queries for 5 rows as for 100.
    const withStatus = await attachEffectiveStatusBulk(tenantId, data ?? []);
    const marked = await attachNeedsAttentionMarker(tenantId, withStatus, options.viewer);
    return { data: marked as unknown as EventListItemRow[], hasMore: offset + withStatus.length < (count ?? 0) };
  }

  const { data: candidates, error } = await query;
  if (error) throw error;
  if (!candidates || candidates.length === 0) return { data: [], hasMore: false };

  const { data: statuses, error: statusError } = await db.rpc('get_events_effective_statuses', {
    p_tenant_id: tenantId,
    p_event_ids: candidates.map((e: { id: string }) => e.id),
  });
  if (statusError) throw statusError;

  const statusById = new Map<string, string>();
  for (const s of (statuses ?? []) as { event_id: string; effective_status: string }[]) {
    statusById.set(s.event_id, s.effective_status);
  }
  const withStatus = candidates.map((e: { id: string }) => ({ ...e, effective_status: statusById.get(e.id) ?? 'DRAFT' }));
  const matching = withStatus.filter((e: { effective_status: string }) => options.status!.includes(e.effective_status));
  const page = matching.slice(offset, offset + limit);
  const marked = await attachNeedsAttentionMarker(tenantId, page, options.viewer);

  return { data: marked as unknown as EventListItemRow[], hasMore: offset + page.length < matching.length };
}

// FP-222-adj-1: the web admin events list marker — needs_attention and
// needs_attention_tasks for the page of rows just fetched, with the SAME rule as the
// mobile flag (computeIndicatorFlags): only for an Admin-tier viewer or a Leader for
// the events they own; the event must be live (SCHEDULED or ACTIVE — not draft,
// cancelled or ended) and have an outstanding refusal whose person still resolves as
// an assignee (events_with_outstanding_refusals). Batched: one RPC for the page, then
// the task names in a constant number of queries — nothing per row.
async function attachNeedsAttentionMarker<T extends { id: string; owner_member_id?: string | null; effective_status: string }>(
  tenantId: string, rows: T[], viewer: ListEventsOptions['viewer']
): Promise<(Omit<T, 'owner_member_id'> & { needs_attention: boolean; needs_attention_tasks: string[] })[]> {
  const candidates = viewer
    ? rows.filter((r) => (isAdminTier(viewer.role) || r.owner_member_id === viewer.memberId) && ['SCHEDULED', 'ACTIVE'].includes(r.effective_status))
    : [];

  let flagged = new Set<string>();
  let names = new Map<string, string[]>();
  if (candidates.length > 0) {
    const { data, error } = await serviceClient().rpc('events_with_outstanding_refusals', {
      p_tenant_id: tenantId,
      p_event_ids: candidates.map((r) => r.id),
    });
    if (error) throw error;
    flagged = new Set(((data ?? []) as { event_id: string }[]).map((r) => r.event_id));
    if (flagged.size > 0) names = await listRefusedTaskNamesByEvent(tenantId, [...flagged]);
  }

  return rows.map((row) => {
    const { owner_member_id: _owner, ...rest } = row;
    void _owner;
    return { ...rest, needs_attention: flagged.has(row.id), needs_attention_tasks: flagged.has(row.id) ? (names.get(row.id) ?? []) : [] };
  });
}

// FP-167-1: found live while changing listEvents()'s contract, not in the DIP's
// own file list — the RSVP and Attendance report pages both called
// listEvents(tenantId) with no options, for an unconditional "every event, id/
// name/start_datetime only" filter-dropdown source, unrelated to the admin
// Events page's new pagination. Splitting this out preserves their exact prior
// behavior (all events, no cap) without contorting the new paginated
// listEvents() into serving two genuinely different call shapes, and without
// the arbitrary "just pass a big limit" hack that would silently cap out for a
// tenant with enough historical events.
export async function listEventOptions(tenantId: string): Promise<{ id: string; name: string; start_datetime: string }[]> {
  const { data, error } = await serviceClient()
    .from('events')
    .select('id, name, start_datetime')
    .eq('tenant_id', tenantId)
    .order('start_datetime', { ascending: true });

  if (error) throw error;
  return data ?? [];
}

// FP-94/FP-66: member-scoped "my events" — event_attendees is the materialized
// invite list (populated by handle_event_scheduling() on publish), so this is
// the source of truth for "what's this member invited to" with zero manual
// target-matching. DRAFT events never get an event_attendees row, so they're
// excluded automatically. CANCELLED is deliberately not filtered out (FP-66 AC).
//
// FP-223: role-tiered visibility layered on top — Members see only what they're
// targeted on (unchanged); Leader-tier also sees events they own
// (owner_member_id); Admin-tier sees every event in the tenant. This only
// changes which events appear in the caller's own list — event_attendees itself
// (notifications, badge counts, rosters) is untouched.
export async function listEventsForMember(tenantId: string, memberId: string, role: Role) {
  const db = serviceClient();
  const seesAll = isAdminTier(role);
  const seesOwned = !seesAll && isLeaderTierOrAbove(role);

  // FP-223-adj-2: the events this member is genuinely invited to (an
  // event_attendees row), tracked separately from everything else they can now
  // see (Admin: all events; Leader: owned events). Only used to mark each
  // result with is_attendee — never to restrict the Admin list.
  const { data: attendeeRows, error: attendeeError } = await db
    .from('event_attendees')
    .select('event_id')
    .eq('tenant_id', tenantId)
    .eq('member_id', memberId);

  if (attendeeError) throw attendeeError;

  const attendeeEventIds = new Set((attendeeRows ?? []).map((r: { event_id: string }) => r.event_id));

  // null means "no id restriction" (Admin-tier: every event in the tenant).
  let eventIds: string[] | null = null;
  if (!seesAll) {
    const ids = new Set(attendeeEventIds);

    if (seesOwned) {
      const { data: ownedRows, error: ownedError } = await db
        .from('events')
        .select('id')
        .eq('tenant_id', tenantId)
        .eq('owner_member_id', memberId);

      if (ownedError) throw ownedError;
      for (const r of (ownedRows ?? []) as { id: string }[]) ids.add(r.id);
    }

    eventIds = [...ids];
    if (eventIds.length === 0) return [];
  }

  let eventsQuery = db
    .from('events')
    .select('id, name, status, version, owner_member_id, start_datetime, end_datetime, location_name, location_address, target, event_type_id, online_meeting_resource_id, online_meeting_url, online_meeting_platform_label, rsvp_closure_days, announcement_body, guests_allowed, created_at, created_by_member_id, event_type:event_types(id, name, system_key), created_by_member:members!created_by_member_id(id, first_name, last_name)')
    .eq('tenant_id', tenantId);

  if (eventIds) eventsQuery = eventsQuery.in('id', eventIds);

  if (seesAll || seesOwned) {
    // Bound the widened queries before the per-row effective-status lookup
    // below (one RPC per event): the exclusion filter further down drops
    // CANCELLED, and COMPLETED/LOCKED — an event is LOCKED once it has been over
    // for longer than tenants.attendance_window_hours, which is CHECK-capped at
    // 720h (30 days). So nothing older than that, or cancelled, could survive
    // that filter anyway, and this keeps an Admin's "every event" query from
    // fetching the tenant's entire history.
    const cutoff = new Date(Date.now() - 720 * 60 * 60 * 1000).toISOString();
    // FP-223-adj-1: DRAFT is excluded too — drafts are web-admin-only. The
    // Member path never sees them (no event_attendees row before publish), but
    // these two branches query events directly and would otherwise leak them.
    eventsQuery = eventsQuery.neq('status', 'CANCELLED').neq('status', 'DRAFT').gte('end_datetime', cutoff);
  }

  const { data: events, error: eventsError } = await eventsQuery
    .order('start_datetime', { ascending: true });

  if (eventsError) throw eventsError;

  // DIP-FP-191-web: event_type embed comes back as either an object or a
  // single-element array depending on how PostgREST infers the relationship
  // cardinality — normalized here rather than at every call site, same
  // defensive pattern as getEventRoster()'s members embed below.
  // DIP-FP-191-web-adj-1: created_by_member gets the same normalization —
  // additionally null (not just possibly-array) for events that predate
  // FP-114-web's created_by_member_id column.
  const normalizedEvents = (events ?? []).map((e) => ({
    ...e,
    event_type: Array.isArray(e.event_type) ? e.event_type[0] : e.event_type,
    created_by_member: Array.isArray(e.created_by_member) ? (e.created_by_member[0] ?? null) : e.created_by_member,
  }));

  const withEffectiveStatus = await attachEffectiveStatusBulk(tenantId, normalizedEvents);

  // FP-166: reverses FP-94/FP-66's original decision to let CANCELLED events pass
  // through regardless of timing — Joseph now wants them filtered out of My Events
  // entirely, matching how COMPLETED/LOCKED are already excluded.
  const upcoming = withEffectiveStatus.filter(
    (e) => !['COMPLETED', 'LOCKED', 'CANCELLED'].includes(e.effective_status)
  );
  if (upcoming.length === 0) return [];

  // DIP-FP-191-web-adj-2: one batch acknowledgement lookup for the whole page,
  // not a query per row — merged into the final map below same as rsvpByEvent.
  const [{ data: rsvps, error: rsvpError }, tenantDefaultDays, acknowledgedAtMap, indicatorFlags] = await Promise.all([
    db
      .from('rsvps')
      .select('event_id, rsvp_status, rsvp_reason')
      .eq('tenant_id', tenantId)
      .eq('member_id', memberId)
      .in('event_id', upcoming.map((e) => e.id)),
    getTenantRsvpClosureDaysDefault(tenantId),
    getAcknowledgedAtMap(tenantId, memberId, upcoming.map((e) => e.id)),
    // FP-222: both flags for the whole page in two batched queries, never per event.
    computeIndicatorFlags(tenantId, memberId, role, upcoming),
  ]);

  if (rsvpError) throw rsvpError;

  const rsvpByEvent = new Map(
    (rsvps ?? []).map((r: { event_id: string; rsvp_status: string; rsvp_reason: string | null }) => [r.event_id, r])
  );

  return upcoming.map((e) => {
    const rsvp = rsvpByEvent.get(e.id);
    // version and owner_member_id were selected only to compute the FP-222 flags; they
    // are not part of the list payload (the detail response carries them already).
    const { version: _version, owner_member_id: _owner, ...listFields } = e;
    void _version; void _owner;
    return {
      ...listFields,
      rsvp_status: (rsvp?.rsvp_status as 'YES' | 'NO' | undefined) ?? null,
      rsvp_reason: rsvp?.rsvp_reason ?? null,
      rsvp_closure_at: computeRsvpClosureAt(e.start_datetime, e.rsvp_closure_days, tenantDefaultDays),
      acknowledged_at: acknowledgedAtMap.get(e.id) ?? null,
      // FP-223-adj-2: false for events visible only via Admin/owner widening —
      // the caller was never invited, so mobile must not prompt/badge/allow RSVP.
      is_attendee: attendeeEventIds.has(e.id),
      needs_attention: indicatorFlags.get(e.id)?.needs_attention ?? false,
      needs_attention_tasks: indicatorFlags.get(e.id)?.needs_attention_tasks ?? [],
      is_modified: indicatorFlags.get(e.id)?.is_modified ?? false,
      modified_fields: indicatorFlags.get(e.id)?.modified_fields ?? [],
    };
  });
}

// FP-222: the two Events-tab indicators for a set of events, in a constant number of
// queries however many events there are (one read of the caller's view rows, one call
// to events_with_outstanding_refusals) — never per event.
//
//   needs_attention  only for the event's OWNER (events.owner_member_id = caller) or an
//                    Admin-tier caller; an event with no owner is therefore Admin-only.
//                    Requires an outstanding refusal (a current REFUSED response whose
//                    person still resolves as an assignee — see the SQL function) and a
//                    live event (SCHEDULED or ACTIVE: not draft, cancelled or ended).
//   is_modified      the caller has a view row for the event AND events.version is
//                    greater than the version they last saw. No row = false.
interface IndicatorEvent { id: string; version: number; owner_member_id: string | null; effective_status: string }

interface IndicatorFlags {
  needs_attention: boolean;
  needs_attention_tasks: string[];
  is_modified: boolean;
  modified_fields: string[];
}

// FP-222-adj-1: the flags now also say WHAT — needs_attention_tasks (names of the tasks
// with an outstanding refusal; only when needs_attention is true) and modified_fields
// (labels of what changed since the caller last opened the event, from the audit log —
// see modifiedFields.ts; only when is_modified is true). Both are batched: the task
// names in a constant number of queries, the audit entries in ONE.
async function computeIndicatorFlags(
  tenantId: string, memberId: string, role: Role | undefined, events: IndicatorEvent[]
): Promise<Map<string, IndicatorFlags>> {
  const flags = new Map<string, IndicatorFlags>();
  if (events.length === 0) return flags;

  const db = serviceClient();
  const isAdmin = role ? isAdminTier(role) : false;
  const attentionCandidates = events.filter(
    (e) => (isAdmin || e.owner_member_id === memberId) && ['SCHEDULED', 'ACTIVE'].includes(e.effective_status)
  );

  const [viewsResult, refusalsResult] = await Promise.all([
    db.from('event_member_views')
      .select('event_id, last_seen_version')
      .eq('tenant_id', tenantId)
      .eq('member_id', memberId)
      .in('event_id', events.map((e) => e.id)),
    attentionCandidates.length > 0
      ? db.rpc('events_with_outstanding_refusals', { p_tenant_id: tenantId, p_event_ids: attentionCandidates.map((e) => e.id) })
      : Promise.resolve({ data: [] as { event_id: string }[], error: null }),
  ]);
  if (viewsResult.error) throw viewsResult.error;
  if (refusalsResult.error) throw refusalsResult.error;

  const lastSeen = new Map((viewsResult.data ?? []).map((v: { event_id: string; last_seen_version: number }) => [v.event_id, v.last_seen_version]));
  const withRefusal = new Set(((refusalsResult.data ?? []) as { event_id: string }[]).map((r) => r.event_id));

  const modified = events.filter((e) => {
    const seen = lastSeen.get(e.id);
    return seen !== undefined && e.version > seen;
  });
  const [taskNames, modifiedFields] = await Promise.all([
    withRefusal.size > 0 ? listRefusedTaskNamesByEvent(tenantId, [...withRefusal]) : Promise.resolve(new Map<string, string[]>()),
    getModifiedFieldsByEvent(tenantId, modified.map((e) => ({ id: e.id, lastSeenVersion: lastSeen.get(e.id)!, currentVersion: e.version }))),
  ]);

  for (const e of events) {
    const seen = lastSeen.get(e.id);
    const isModified = seen !== undefined && e.version > seen;
    flags.set(e.id, {
      needs_attention: withRefusal.has(e.id),
      needs_attention_tasks: withRefusal.has(e.id) ? (taskNames.get(e.id) ?? []) : [],
      is_modified: isModified,
      modified_fields: isModified ? (modifiedFields.get(e.id) ?? ['Details']) : [],
    });
  }
  return flags;
}

// FP-222: records that memberId has seen this event at `version` (default: the event's
// current version). Never stores a version above the event's current one (a client can't
// claim to have seen the future) and never lowers a stored one (the SQL function keeps
// GREATEST). No access check here — recordEventViewForCaller is the caller-facing form.
export async function recordEventView(tenantId: string, memberId: string, eventId: string, version?: number): Promise<number> {
  if (version !== undefined && (!Number.isInteger(version) || version < 0)) {
    const err = new Error('version must be a non-negative integer') as Error & { code: string };
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  const db = serviceClient();
  const { data: event, error } = await db
    .from('events')
    .select('version')
    .eq('id', eventId)
    .eq('tenant_id', tenantId)
    .single();
  if (error || !event) {
    const err = new Error('Event not found') as Error & { code: string };
    err.code = 'NOT_FOUND';
    throw err;
  }

  const current = event.version as number;
  const toStore = version === undefined ? current : Math.min(version, current);

  const { error: rpcError } = await db.rpc('record_event_view', {
    p_tenant_id: tenantId, p_event_id: eventId, p_member_id: memberId, p_version: toStore,
  });
  if (rpcError) throw rpcError;
  // FP-222-adj-1: the version this call recorded, after clamping to the event's current
  // version — what POST /api/events/:id/view returns. (A lower version posted later
  // returns that lower number even though the stored value, kept by GREATEST, stays higher.)
  return toStore;
}

// FP-222 / FP-240 / FP-239: "may this caller open this event" — ONE rule for every event
// endpoint (web and phone). Admin tier may open any event of the tenant. A Leader-tier caller
// may open events they own, are invited to, or currently hold a task on. A Member may open
// events they are invited to or currently hold a task on. "Currently hold a task" means
// resolving as an assignee (directly or through a group) of any task on a non-draft event
// (is_member_assigned_to_event); it grants the same access as an invitation. Anything else is
// FORBIDDEN_SCOPE; an event that does not exist (or belongs to another tenant) is NOT_FOUND.
// Shared by every route that reads one event: GET /api/events/:id, .../reminder-context,
// .../roster (both views), POST .../view, GET /api/event-tasks-assignments?event_id= and the
// announcement acknowledgement roster, so they can never drift. Checks run cheap-first and
// stop at the first match: Admin, owner (Leader tier), invited, assigned.
export type CallerEventAccess = 'OK' | 'NOT_FOUND' | 'FORBIDDEN_SCOPE';

export async function canCallerOpenEvent(
  tenantId: string, memberId: string, role: Role, eventId: string
): Promise<CallerEventAccess> {
  const { data: event, error } = await serviceClient()
    .from('events')
    .select('id, owner_member_id')
    .eq('id', eventId)
    .eq('tenant_id', tenantId)
    .single();
  if (error || !event) return 'NOT_FOUND';

  const allowed =
    isAdminTier(role) ||
    (isLeaderTierOrAbove(role) && event.owner_member_id === memberId) ||
    (await isEventAttendee(tenantId, eventId, memberId)) ||
    (await isMemberAssignedToEvent(tenantId, eventId, memberId));
  return allowed ? 'OK' : 'FORBIDDEN_SCOPE';
}

export async function assertCallerCanOpenEvent(
  tenantId: string, memberId: string, role: Role, eventId: string
): Promise<void> {
  const access = await canCallerOpenEvent(tenantId, memberId, role, eventId);
  if (access === 'NOT_FOUND') {
    const err = new Error('Event not found') as Error & { code: string };
    err.code = 'NOT_FOUND';
    throw err;
  }
  if (access === 'FORBIDDEN_SCOPE') {
    const err = new Error('You do not have access to this event') as Error & { code: string };
    err.code = 'FORBIDDEN_SCOPE';
    throw err;
  }
}

// FP-239: does this member currently resolve as an assignee of any task on this (non-draft)
// event — the "assigned" clause of the rule above. One RPC; the resolution rule is
// resolve_assignee_member_ids's, plus tenant and active-member filtering.
async function isMemberAssignedToEvent(tenantId: string, eventId: string, memberId: string): Promise<boolean> {
  const { data, error } = await serviceClient().rpc('is_member_assigned_to_event', {
    p_tenant_id: tenantId,
    p_event_id: eventId,
    p_member_id: memberId,
  });
  if (error) throw error;
  return data === true;
}

// FP-222: POST /api/events/:id/view — behavior and error codes unchanged; the access rule
// now lives in assertCallerCanOpenEvent above.
export async function recordEventViewForCaller(
  tenantId: string, memberId: string, role: Role, eventId: string, version?: number
): Promise<number> {
  await assertCallerCanOpenEvent(tenantId, memberId, role, eventId);
  return recordEventView(tenantId, memberId, eventId, version);
}

// FP-222 editor rule: whoever just changed an event must never see their own change as
// "modified", so every successful edit / task-assignment write records a view for the
// ACTOR at the event's new version. Best-effort by design — a failure is logged and
// never fails the edit that already succeeded.
export async function recordEventViewBestEffort(tenantId: string, memberId: string | undefined, eventId: string | null | undefined): Promise<void> {
  if (!memberId || !eventId) return;
  try {
    await recordEventView(tenantId, memberId, eventId);
  } catch (e) {
    console.error('[FP-222] could not record the editor view (ignored):', (e as { code?: string })?.code ?? '', (e as Error)?.message ?? e);
  }
}

// FP-223-adj-3: single-event form of the event_attendees lookup
// listEventsForMember() uses — whether this caller is genuinely invited.
async function isEventAttendee(tenantId: string, eventId: string, memberId: string): Promise<boolean> {
  const { data, error } = await serviceClient()
    .from('event_attendees')
    .select('event_id')
    .eq('tenant_id', tenantId)
    .eq('event_id', eventId)
    .eq('member_id', memberId)
    .limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}

// DIP-FP-191-web-adj-1: callerMemberId is optional and additive — existing
// callers (getEventRoster, cancelEvent, getEventReminderContext) pass only
// (id, tenantId) and get acknowledged_at: null with no extra query, since
// none of them need per-caller state. Only GET /api/events/:id passes it.
export async function getEventById(id: string, tenantId: string, callerMemberId?: string, callerRole?: Role) {
  const { data: event, error } = await serviceClient()
    .from('events')
    .select('id, name, status, start_datetime, end_datetime, location_name, location_address, target, event_type_id, talk_id, version, created_at, updated_at, recurrence_series_id, online_meeting_resource_id, online_meeting_url, online_meeting_platform_label, rsvp_closure_days, announcement_body, guests_allowed, feedback_enabled, created_by_member_id, owner_member_id, event_type:event_types(id, name, system_key), created_by_member:members!created_by_member_id(id, first_name, last_name)')
    .eq('id', id)
    .eq('tenant_id', tenantId)
    .single();

  if (error || !event) {
    const err = new Error('Event not found') as Error & { code: string };
    err.code = 'NOT_FOUND';
    throw err;
  }

  const [{ data: effectiveStatus, error: statusError }, tenantDefaultDays, acknowledgedAt, isAttendee] = await Promise.all([
    serviceClient().rpc('get_event_effective_status', { p_event_id: id }),
    getTenantRsvpClosureDaysDefault(tenantId),
    callerMemberId ? getAcknowledgedAt(tenantId, id, callerMemberId) : Promise.resolve(null),
    callerMemberId ? isEventAttendee(tenantId, id, callerMemberId) : Promise.resolve(false),
  ]);
  if (statusError) throw statusError;

  // DIP-FP-191-web: same embed-cardinality normalization as listEventsForMember.
  const eventType = Array.isArray(event.event_type) ? event.event_type[0] : event.event_type;
  const createdByMember = Array.isArray(event.created_by_member) ? (event.created_by_member[0] ?? null) : event.created_by_member;

  // FP-222: the same two flags as the list, computed by the same function, as they
  // stand BEFORE this request records a view (recording is POST /api/events/:id/view).
  // Only when the caller is known — internal callers pass no caller and get false/false.
  const flags = callerMemberId
    ? (await computeIndicatorFlags(tenantId, callerMemberId, callerRole, [{
        id: event.id, version: event.version, owner_member_id: event.owner_member_id, effective_status: effectiveStatus as string,
      }])).get(event.id)
    : undefined;

  return {
    ...event,
    event_type: eventType,
    created_by_member: createdByMember,
    acknowledged_at: acknowledgedAt,
    // FP-223-adj-3: same meaning as on the list endpoint — true only with a real
    // event_attendees row. Always false when no callerMemberId is passed (the
    // internal callers that don't need per-caller state).
    is_attendee: isAttendee,
    needs_attention: flags?.needs_attention ?? false,
    needs_attention_tasks: flags?.needs_attention_tasks ?? [],
    is_modified: flags?.is_modified ?? false,
    modified_fields: flags?.modified_fields ?? [],
    effective_status: effectiveStatus as string,
    rsvp_closure_at: computeRsvpClosureAt(event.start_datetime, event.rsvp_closure_days, tenantDefaultDays),
  };
}

export interface EventReminderFormation {
  course_name: string;
  module_name: string;
  talk_name: string;
  talk_description: string | null;
}

// FP-96: resolves the Course/Module/Talk chain server-side so the mobile reminder
// notification never needs to chain three calls at fire time. Name resolution is
// alias-or-name at each level; only the Talk contributes its description.
// Any missing/soft-deleted link in the chain is treated the same as no talk_id —
// formation is omitted cleanly, no error (matches FP-96's own "no Talk assigned" AC).
export async function getEventReminderContext(eventId: string, tenantId: string) {
  const event = await getEventById(eventId, tenantId); // NOT_FOUND if missing/cross-tenant

  if (!event.talk_id) {
    return { ...event, formation: null };
  }

  const talk = await getTalk(event.talk_id, tenantId);
  if (!talk) return { ...event, formation: null };

  const talkModule = await getModule(talk.module_id, tenantId);
  if (!talkModule) return { ...event, formation: null };

  const course = await getCourse(talkModule.course_id, tenantId);
  if (!course) return { ...event, formation: null };

  const formation: EventReminderFormation = {
    course_name: course.alias || course.name,
    module_name: talkModule.alias || talkModule.name,
    talk_name: talk.alias || talk.name,
    talk_description: talk.description,
  };

  return { ...event, formation };
}

// DIP-FP-114-web: scopeToOwnerMemberId mirrors updateEvent()'s ownership check —
// requires a pre-fetch (getEventById) only when provided, since the RPC itself
// has no notion of caller identity to enforce this against.
// FP-161-2: gated on owner_member_id (transferable), not created_by_member_id
// (permanent audit history only, no longer read for permission checks).
export async function cancelEvent(id: string, tenantId: string, actorMemberId?: string | null, scopeToOwnerMemberId?: string) {
  if (scopeToOwnerMemberId) {
    const event = await getEventById(id, tenantId); // throws NOT_FOUND if missing/cross-tenant
    if (event.owner_member_id !== scopeToOwnerMemberId) {
      const err = new Error('You may only cancel events you own') as Error & { code: string };
      err.code = 'FORBIDDEN_SCOPE';
      throw err;
    }
  }

  const { data, error } = await serviceClient().rpc('cancel_event_with_audit', {
    p_event_id: id,
    p_tenant_id: tenantId,
    p_actor_member_id: actorMemberId ?? null,
  });

  if (error) {
    const msg = error.message ?? '';
    if (msg.includes('not found for tenant')) {
      const err = new Error('Event not found') as Error & { code: string };
      err.code = 'NOT_FOUND';
      throw err;
    }
    if (msg.includes('cannot be cancelled from status')) {
      const err = new Error(msg) as Error & { code: string };
      err.code = 'INVALID_STATE_TRANSITION';
      throw err;
    }
    throw error;
  }

  const row = Array.isArray(data) ? data[0] : data;
  return row;
}

// FP-161-2: single-event owner reassignment, Admin-only. Mirrors reassignGroupOwner's
// NOT_FOUND_IN_TENANT mapping, plus VALIDATION_ERROR for an inactive/foreign-tenant new
// owner (matches bulkReassignLeaderMembers's/reassignGroupOwner's error-mapping convention).
export async function reassignEventOwner(
  eventId: string, tenantId: string, newOwnerMemberId: string, actorMemberId: string
) {
  const { data, error } = await serviceClient().rpc('reassign_event_owner_with_audit', {
    p_event_id: eventId,
    p_tenant_id: tenantId,
    p_new_owner_member_id: newOwnerMemberId,
    p_actor_member_id: actorMemberId,
  });

  if (error) {
    const msg = error.message ?? '';
    if (msg.includes('NOT_FOUND_IN_TENANT')) {
      const err = new Error('Event not found') as Error & { code: string };
      err.code = 'NOT_FOUND_IN_TENANT';
      throw err;
    }
    if (msg.includes('VALIDATION_ERROR')) {
      const err = new Error(msg) as Error & { code: string };
      err.code = 'VALIDATION_ERROR';
      throw err;
    }
    throw error;
  }
  const row = Array.isArray(data) ? data[0] : data;
  return row;
}

// FP-161-2: atomic bulk reassignment — thin wrapper over
// bulk_reassign_event_owner_with_audit(), which reuses reassign_event_owner_with_audit()
// per affected event inside one transaction (mirrors bulkReassignGroupOwner's shape).
export async function bulkReassignEventOwner(
  outgoingOwnerId: string, incomingOwnerId: string, tenantId: string, actorMemberId: string
) {
  const { data, error } = await serviceClient().rpc('bulk_reassign_event_owner_with_audit', {
    p_outgoing_owner_id: outgoingOwnerId,
    p_incoming_owner_id: incomingOwnerId,
    p_tenant_id: tenantId,
    p_actor_member_id: actorMemberId,
  });

  if (error) {
    const msg = error.message ?? '';
    if (msg.includes('VALIDATION_ERROR')) {
      const err = new Error(msg) as Error & { code: string };
      err.code = 'VALIDATION_ERROR';
      throw err;
    }
    if (msg.includes('CROSS_TENANT_ACCESS')) {
      const err = new Error(msg) as Error & { code: string };
      err.code = 'CROSS_TENANT_ACCESS';
      throw err;
    }
    throw error;
  }
  const row = Array.isArray(data) ? data[0] : data;
  return row;
}

export interface RosterEntry {
  member_id: string;
  first_name: string;
  last_name: string;
  response: 'ACCEPTED' | 'DECLINED' | 'TENTATIVE' | 'NOT_RESPONDED';
  rsvp_reason: string | null;
  // DIP-FP-189-web-adj-1: null for every non-Yes response, and for Yes
  // responses on events that don't allow guests — same "absence = no value"
  // contract as everywhere else guest_count appears.
  guest_count: number | null;
}

// Strictly RSVP-scoped (FP-67 Design Decision) — does not pull in self-report or
// official attendance data. event_attendees is the full invited roster; rsvps is
// each member's response, if any. Both sides tenant-scoped.
//
// FP-95: scopeToLeaderMemberId, when provided, filters the roster down to members
// assigned to that leader via getMembersAssignedToLeader() — reused as-is, not
// reimplemented. Omitted (Admin callers) preserves FP-67's full-roster behavior.
//
// FP-240: options. The DEFAULT ({}) is exactly the behavior above, so every existing caller
// (the web admin page's `?view=admin` read, tests) is unchanged.
//   hideRemoved — drop attendees whose member has been removed (members.deleted_at set),
//     for past and upcoming events alike. The attendee row itself is untouched (history).
//   viewer      — redact each person's decline reason: rsvp_reason is returned only when
//     the viewer is Admin tier, or is that person themself, or is the LEADER of that person
//     (the person is in the viewer's assigned members — computed once per request); null for
//     everyone else. response and guest_count are never redacted.
export interface RosterOptions {
  viewer?: { memberId: string; role: Role };
  hideRemoved?: boolean;
}

export async function getEventRoster(
  eventId: string, tenantId: string, scopeToLeaderMemberId?: string, options: RosterOptions = {}
): Promise<RosterEntry[]> {
  const db = serviceClient();

  const event = await getEventById(eventId, tenantId); // NOT_FOUND if missing/cross-tenant
  void event;

  const { data: attendees, error: attendeesError } = await db
    .from('event_attendees')
    .select('member_id, members(first_name, last_name, deleted_at)')
    .eq('event_id', eventId)
    .eq('tenant_id', tenantId);

  if (attendeesError) throw attendeesError;

  let scopedAttendees = attendees ?? [];
  if (options.hideRemoved) {
    // The joined members row decides: a removed member — or an attendee whose member row
    // cannot be read at all — is dropped, never returned with blank names.
    scopedAttendees = scopedAttendees.filter((a: { members: unknown }) => {
      const m = Array.isArray(a.members) ? a.members[0] : a.members;
      return !!m && (m as { deleted_at: string | null }).deleted_at === null;
    });
  }
  if (scopeToLeaderMemberId) {
    const assignedMembers = await getMembersAssignedToLeader(scopeToLeaderMemberId, tenantId);
    const assignedIds = new Set(assignedMembers.map((m) => (m as { id: string }).id));
    scopedAttendees = scopedAttendees.filter((a: { member_id: string }) => assignedIds.has(a.member_id));
  }

  const { data: rsvps, error: rsvpError } = await db
    .from('rsvps')
    .select('member_id, rsvp_status, rsvp_reason, guest_count')
    .eq('event_id', eventId)
    .eq('tenant_id', tenantId);

  if (rsvpError) throw rsvpError;

  const rsvpByMember = new Map(
    (rsvps ?? []).map(r => [r.member_id as string, r as { rsvp_status: string; rsvp_reason: string | null; guest_count: number | null }])
  );

  // FP-240: whose decline reason this viewer may read. Admin tier: everyone's. Leader tier:
  // only the people assigned to them (ONE lookup per request, not per row). Anyone: their own.
  const viewer = options.viewer;
  let assignedToViewer = new Set<string>();
  if (viewer && isExactlyLeaderTier(viewer.role)) {
    const assigned = await getMembersAssignedToLeader(viewer.memberId, tenantId);
    assignedToViewer = new Set(assigned.map((m) => (m as { id: string }).id));
  }
  const canSeeReason = (memberId: string): boolean =>
    !viewer || isAdminTier(viewer.role) || viewer.memberId === memberId || assignedToViewer.has(memberId);

  return scopedAttendees.map((a: { member_id: string; members: { first_name: string; last_name: string } | { first_name: string; last_name: string }[] | null }) => {
    const member = Array.isArray(a.members) ? a.members[0] : a.members;
    const rsvp = rsvpByMember.get(a.member_id);
    const response: RosterEntry['response'] =
      !rsvp
        ? 'NOT_RESPONDED'
        : rsvp.rsvp_status === 'YES'
        ? 'ACCEPTED'
        : rsvp.rsvp_status === 'TENTATIVE'
        ? 'TENTATIVE'
        : 'DECLINED';

    return {
      member_id: a.member_id,
      first_name: member?.first_name ?? '',
      last_name: member?.last_name ?? '',
      response,
      rsvp_reason: canSeeReason(a.member_id) ? (rsvp?.rsvp_reason ?? null) : null,
      guest_count: rsvp?.guest_count ?? null,
    };
  });
}
