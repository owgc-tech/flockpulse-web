-- FP-315: keep the invited roster (event_attendees) in step with group membership.
--
-- Today event_attendees is filled only when an event goes DRAFT -> SCHEDULED
-- (handle_event_scheduling) and when a scheduled event's target is edited (FP-156).
-- Joining or leaving a group only changes `assignments`, so a person who joins Everyone
-- after an event was published is never invited, and a person who leaves a group stays
-- invited.
--
-- Rule (Joseph, 2026-12-10): only events that have NOT STARTED (start_datetime > now()),
-- same tenant, status SCHEDULED (announcements included; they have a real start_datetime).
--   * GROUP assignment becomes active (insert, or deleted_at back to NULL):
--       add the member to every such event whose target.group_ids contains the group.
--   * GROUP assignment is soft-deleted (deleted_at set):
--       remove the member from those events, UNLESS still covered by another active GROUP
--       assignment whose group is in the event's target.group_ids, or by the event's
--       target.member_ids.
--   * DRAFT, CANCELLED, started and ended events are never touched. LEADER rows do nothing.
--   * rsvps and attendance are independent of event_attendees and are not touched.
--
-- One AFTER ROW trigger on assignments, same transaction as the membership change.
-- Purely additive: no existing function or trigger is replaced, no existing data is
-- changed. Idempotent (CREATE OR REPLACE FUNCTION, DROP TRIGGER IF EXISTS).
-- Trigger functions need no EXECUTE grant at fire time, so EXECUTE is closed (FP-228).

CREATE OR REPLACE FUNCTION public.sync_event_roster_on_group_assignment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_joined BOOLEAN := FALSE;
  v_left   BOOLEAN := FALSE;
BEGIN
  IF NEW.assignment_type IS DISTINCT FROM 'GROUP' OR NEW.group_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    v_joined := (NEW.deleted_at IS NULL);
  ELSIF TG_OP = 'UPDATE' THEN
    v_joined := (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL);
    v_left   := (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL);
  END IF;

  IF v_joined THEN
    -- Only active members are invited (a removed member is an anonymous shell).
    INSERT INTO event_attendees (tenant_id, event_id, member_id)
    SELECT e.tenant_id, e.id, NEW.member_id
    FROM events e
    WHERE e.tenant_id = NEW.tenant_id
      AND e.status = 'SCHEDULED'
      AND e.start_datetime > now()
      AND e.target->'group_ids' @> jsonb_build_array(NEW.group_id::text)
      AND EXISTS (
        SELECT 1 FROM members m
        WHERE m.id = NEW.member_id AND m.tenant_id = NEW.tenant_id AND m.deleted_at IS NULL
      )
    ON CONFLICT DO NOTHING;
  ELSIF v_left THEN
    DELETE FROM event_attendees ea
    USING events e
    WHERE ea.event_id = e.id
      AND ea.tenant_id = NEW.tenant_id
      AND ea.member_id = NEW.member_id
      AND e.tenant_id = NEW.tenant_id
      AND e.status = 'SCHEDULED'
      AND e.start_datetime > now()
      AND e.target->'group_ids' @> jsonb_build_array(NEW.group_id::text)
      -- still named directly in the event's member list
      AND NOT COALESCE(e.target->'member_ids' @> jsonb_build_array(NEW.member_id::text), FALSE)
      -- still in another active group the event targets
      AND NOT EXISTS (
        SELECT 1 FROM assignments a2
        WHERE a2.tenant_id = e.tenant_id
          AND a2.member_id = NEW.member_id
          AND a2.assignment_type = 'GROUP'
          AND a2.deleted_at IS NULL
          AND a2.id <> NEW.id
          AND e.target->'group_ids' @> jsonb_build_array(a2.group_id::text)
      );
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.sync_event_roster_on_group_assignment() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trigger_sync_event_roster_on_group_assignment ON public.assignments;
CREATE TRIGGER trigger_sync_event_roster_on_group_assignment
AFTER INSERT OR UPDATE OF deleted_at ON public.assignments
FOR EACH ROW EXECUTE FUNCTION public.sync_event_roster_on_group_assignment();
