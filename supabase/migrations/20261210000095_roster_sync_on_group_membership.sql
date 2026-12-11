-- FP-315: keep the invited roster (event_attendees) in step with group membership.
--
-- Today event_attendees is filled only when an event goes DRAFT -> SCHEDULED
-- (handle_event_scheduling) and when a scheduled event's target is edited (FP-156).
-- Joining or leaving a group only changes `assignments`, so a person who joins Everyone
-- after an event was published is never invited, and a person who leaves a group stays
-- invited.
--
-- Rules (Joseph, 2026-12-10). "Upcoming" means start_datetime > now(), same tenant, status
-- DRAFT or SCHEDULED. CANCELLED, started and past events are never changed.
--   1. Join a group: invited to upcoming SCHEDULED events that target it.
--   2. Leave a group (still in the community): taken off those events, UNLESS another active
--      targeted group or the event's target.member_ids still covers them.
--   3. Removed from the community: taken off upcoming rosters AND out of target.member_ids,
--      however they were invited.
--   4. Group deleted: the group comes out of upcoming target.group_ids, and its members come
--      off the roster unless another targeted group or their name still covers them.
--   * An event whose target ends up empty stays as it is (DRAFT or SCHEDULED, no invitees).
--   * LEADER rows do nothing. rsvps and attendance are not touched. DRAFT events have no roster.
--
-- Contents (all in the same transaction as the change that fires them):
--   A. trigger on assignments (rules 1, 2)
--   B. guard on events.target: upcoming events never keep a removed member or deleted group,
--      including when a stale edit form saves them back (FP-156 resync then sees the clean target)
--   C. trigger on members (rule 3)
--   D. trigger on groups (rule 4)
--   E. validate_event_event_type_id(): let C and D update an event whose type was soft-deleted
--
-- Only E replaces an existing function. No existing data is changed by applying this file.
-- Idempotent (CREATE OR REPLACE FUNCTION, DROP TRIGGER IF EXISTS).
-- Trigger functions need no EXECUTE grant at fire time, so EXECUTE is closed (FP-228).

-- ---------------------------------------------------------------- A. group join and leave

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

-- ---------------------------------------------------------------- B. guard on events.target

CREATE OR REPLACE FUNCTION public.strip_removed_from_event_target()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $function$
BEGIN
  IF NEW.status NOT IN ('DRAFT', 'SCHEDULED') OR NEW.start_datetime <= now() THEN
    RETURN NEW;
  END IF;

  IF jsonb_typeof(NEW.target->'member_ids') = 'array' THEN
    NEW.target := jsonb_set(NEW.target, '{member_ids}', (
      SELECT COALESCE(jsonb_agg(x.id ORDER BY x.ord), '[]'::jsonb)
      FROM jsonb_array_elements_text(NEW.target->'member_ids') WITH ORDINALITY x(id, ord)
      WHERE NOT EXISTS (
        SELECT 1 FROM members m
        WHERE m.tenant_id = NEW.tenant_id AND m.deleted_at IS NOT NULL AND m.id::text = x.id
      )
    ));
  END IF;

  IF jsonb_typeof(NEW.target->'group_ids') = 'array' THEN
    NEW.target := jsonb_set(NEW.target, '{group_ids}', (
      SELECT COALESCE(jsonb_agg(x.id ORDER BY x.ord), '[]'::jsonb)
      FROM jsonb_array_elements_text(NEW.target->'group_ids') WITH ORDINALITY x(id, ord)
      WHERE NOT EXISTS (
        SELECT 1 FROM groups g
        WHERE g.tenant_id = NEW.tenant_id AND g.deleted_at IS NOT NULL AND g.id::text = x.id
      )
    ));
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.strip_removed_from_event_target() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trigger_strip_removed_from_event_target ON public.events;
CREATE TRIGGER trigger_strip_removed_from_event_target
BEFORE INSERT OR UPDATE OF target ON public.events
FOR EACH ROW EXECUTE FUNCTION public.strip_removed_from_event_target();

-- ---------------------------------------------------------------- C. member removed

CREATE OR REPLACE FUNCTION public.remove_member_from_upcoming_events()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_prev TEXT := current_setting('app.target_cleanup', true);
BEGIN
  DELETE FROM event_attendees ea
  USING events e
  WHERE ea.event_id = e.id
    AND ea.tenant_id = NEW.tenant_id
    AND ea.member_id = NEW.id
    AND e.tenant_id = NEW.tenant_id
    AND e.status IN ('DRAFT', 'SCHEDULED')
    AND e.start_datetime > now();

  -- Writing target fires the guard (B), which drops the removed member.
  PERFORM set_config('app.target_cleanup', 'true', true);
  UPDATE events SET target = events.target, updated_at = now()
  WHERE events.tenant_id = NEW.tenant_id
    AND events.status IN ('DRAFT', 'SCHEDULED')
    AND events.start_datetime > now()
    AND events.target->'member_ids' @> jsonb_build_array(NEW.id::text);
  PERFORM set_config('app.target_cleanup', COALESCE(v_prev, ''), true);

  RETURN NEW;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.remove_member_from_upcoming_events() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trigger_remove_member_from_upcoming_events ON public.members;
CREATE TRIGGER trigger_remove_member_from_upcoming_events
AFTER UPDATE OF deleted_at ON public.members
FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
EXECUTE FUNCTION public.remove_member_from_upcoming_events();

-- ---------------------------------------------------------------- D. group deleted

CREATE OR REPLACE FUNCTION public.remove_group_from_upcoming_events()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_prev TEXT := current_setting('app.target_cleanup', true);
BEGIN
  -- soft_delete_group_with_audit() marks the group first, then retires its memberships, so
  -- they are still active here. Roster first: it needs the group still in the target.
  DELETE FROM event_attendees ea
  USING events e
  WHERE ea.event_id = e.id
    AND ea.tenant_id = NEW.tenant_id
    AND e.tenant_id = NEW.tenant_id
    AND e.status = 'SCHEDULED'
    AND e.start_datetime > now()
    AND e.target->'group_ids' @> jsonb_build_array(NEW.id::text)
    AND EXISTS (
      SELECT 1 FROM assignments a
      WHERE a.tenant_id = NEW.tenant_id AND a.group_id = NEW.id AND a.member_id = ea.member_id
        AND a.assignment_type = 'GROUP' AND a.deleted_at IS NULL
    )
    AND NOT COALESCE(e.target->'member_ids' @> jsonb_build_array(ea.member_id::text), FALSE)
    AND NOT EXISTS (
      SELECT 1 FROM assignments a2
      WHERE a2.tenant_id = e.tenant_id
        AND a2.member_id = ea.member_id
        AND a2.assignment_type = 'GROUP'
        AND a2.deleted_at IS NULL
        AND a2.group_id <> NEW.id
        AND e.target->'group_ids' @> jsonb_build_array(a2.group_id::text)
    );

  -- Writing target fires the guard (B), which drops the deleted group.
  PERFORM set_config('app.target_cleanup', 'true', true);
  UPDATE events SET target = events.target, updated_at = now()
  WHERE events.tenant_id = NEW.tenant_id
    AND events.status IN ('DRAFT', 'SCHEDULED')
    AND events.start_datetime > now()
    AND events.target->'group_ids' @> jsonb_build_array(NEW.id::text);
  PERFORM set_config('app.target_cleanup', COALESCE(v_prev, ''), true);

  RETURN NEW;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.remove_group_from_upcoming_events() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trigger_remove_group_from_upcoming_events ON public.groups;
CREATE TRIGGER trigger_remove_group_from_upcoming_events
AFTER UPDATE OF deleted_at ON public.groups
FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
EXECUTE FUNCTION public.remove_group_from_upcoming_events();

-- ---------------------------------------------------------------- E. event type check

-- Unchanged except for the first block. Event types can be soft-deleted while events still use
-- them, and this check runs on every event update: without the block, C or D would raise and
-- the member removal or group deletion would fail. The bypass applies only while C or D is
-- writing, and only when the event type itself is not changing.
CREATE OR REPLACE FUNCTION public.validate_event_event_type_id()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND current_setting('app.target_cleanup', true) = 'true' THEN
    IF NEW.event_type_id = OLD.event_type_id AND NEW.tenant_id = OLD.tenant_id THEN
      RETURN NEW;
    END IF;
  END IF;

  -- No NULL guard needed: event_type_id is NOT NULL on the events table.
  IF NOT EXISTS (
    SELECT 1 FROM event_types
    WHERE id = NEW.event_type_id AND tenant_id = NEW.tenant_id AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'events.event_type_id % is invalid, soft-deleted, or belongs to a different tenant', NEW.event_type_id;
  END IF;
  RETURN NEW;
END;
$function$;
