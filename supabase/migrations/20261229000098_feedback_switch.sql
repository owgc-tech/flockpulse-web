-- FP-335: feedback on/off switch for the community and for each event.
--
-- APPLY THIS BEFORE MERGING the web PR: the new code selects tenants.feedback_enabled and
-- events.feedback_enabled and calls the two functions below. Old code ignores the new
-- columns, so applying the migration alone is safe.
--
-- The effective setting for an event is: community ON and event ON (decided in the
-- application, src/features/event-feedback/feedbackSetting.ts). Every existing community and
-- event gets true, so nothing changes until an Admin turns something off. Event values are
-- kept when the community switch is off, so turning it back on restores them.
--
-- Two small functions are added instead of replacing insert_event_with_audit(),
-- update_event_with_audit() and create_event_series_with_audit(): those three are long, bump
-- events.version and write the whole row to the audit log, and a feedback switch is not event
-- content (it must not mark the event "modified" for members). The functions below do NOT
-- touch events.version or events.updated_at.
--
-- audit_logs.entity_type and audit_logs.action have no CHECK constraint (they are free text,
-- see 20260629000017_audit_logs.sql), so nothing is extended. The new values are
-- ('tenant', 'feedback_setting') and ('event', 'feedback_setting'); payloads hold only
-- {"feedback_enabled": <bool>}.
-- No new table, so no new same-tenant trigger. Both functions are API-only: closed to PUBLIC,
-- anon and authenticated, granted to service_role.
-- Idempotent: safe to run more than once.

ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS feedback_enabled BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE public.events  ADD COLUMN IF NOT EXISTS feedback_enabled BOOLEAN NOT NULL DEFAULT true;

-- ==============================================================
-- Community switch. One transaction: lock the tenant row, change the value, write one audit
-- entry. Setting the value it already has changes nothing and writes no audit entry.
-- Returns true when the value changed.
-- ==============================================================
CREATE OR REPLACE FUNCTION public.set_tenant_feedback_enabled(
    p_tenant_id UUID,
    p_enabled BOOLEAN,
    p_actor_member_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_current BOOLEAN;
BEGIN
  IF p_enabled IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: p_enabled is required';
  END IF;

  SELECT t.feedback_enabled INTO v_current
    FROM tenants t
   WHERE t.id = p_tenant_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND_IN_TENANT';
  END IF;

  IF v_current = p_enabled THEN
    RETURN false;
  END IF;

  UPDATE tenants t SET feedback_enabled = p_enabled WHERE t.id = p_tenant_id;

  PERFORM public.write_audit_log(
    p_tenant_id, 'tenant', p_tenant_id, 'feedback_setting', p_actor_member_id,
    jsonb_build_object('feedback_enabled', v_current),
    jsonb_build_object('feedback_enabled', p_enabled)
  );

  RETURN true;
END;
$$;

-- ==============================================================
-- Event switch, for one or many events (a series). Every id must belong to p_tenant_id, or
-- the whole call is refused. Rows are locked in id order (no deadlock between two calls on
-- overlapping sets). Only rows whose value differs are updated, and each gets one audit
-- entry. events.version and events.updated_at are NOT touched. Returns the number of events
-- changed. An empty array returns 0.
-- ==============================================================
CREATE OR REPLACE FUNCTION public.set_events_feedback_enabled(
    p_tenant_id UUID,
    p_event_ids UUID[],
    p_enabled BOOLEAN,
    p_actor_member_id UUID
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_ids UUID[];
  v_found INTEGER;
  v_changed INTEGER := 0;
  r RECORD;
BEGIN
  IF p_enabled IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: p_enabled is required';
  END IF;

  SELECT COALESCE(array_agg(DISTINCT x), ARRAY[]::UUID[]) INTO v_ids
    FROM unnest(COALESCE(p_event_ids, ARRAY[]::UUID[])) AS u(x)
   WHERE x IS NOT NULL;

  IF cardinality(v_ids) = 0 THEN
    RETURN 0;
  END IF;

  -- All-or-nothing tenant check, and the row locks, in one ordered pass.
  v_found := 0;
  FOR r IN
    SELECT e.id, e.feedback_enabled
      FROM events e
     WHERE e.id = ANY(v_ids) AND e.tenant_id = p_tenant_id
     ORDER BY e.id
       FOR UPDATE
  LOOP
    v_found := v_found + 1;
  END LOOP;

  IF v_found <> cardinality(v_ids) THEN
    RAISE EXCEPTION 'NOT_FOUND_IN_TENANT';
  END IF;

  FOR r IN
    SELECT e.id, e.feedback_enabled
      FROM events e
     WHERE e.id = ANY(v_ids) AND e.tenant_id = p_tenant_id
     ORDER BY e.id
  LOOP
    IF r.feedback_enabled IS DISTINCT FROM p_enabled THEN
      UPDATE events e SET feedback_enabled = p_enabled WHERE e.id = r.id;

      PERFORM public.write_audit_log(
        p_tenant_id, 'event', r.id, 'feedback_setting', p_actor_member_id,
        jsonb_build_object('feedback_enabled', r.feedback_enabled),
        jsonb_build_object('feedback_enabled', p_enabled)
      );

      v_changed := v_changed + 1;
    END IF;
  END LOOP;

  RETURN v_changed;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.set_tenant_feedback_enabled(UUID, BOOLEAN, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_tenant_feedback_enabled(UUID, BOOLEAN, UUID) TO service_role;
REVOKE EXECUTE ON FUNCTION public.set_events_feedback_enabled(UUID, UUID[], BOOLEAN, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_events_feedback_enabled(UUID, UUID[], BOOLEAN, UUID) TO service_role;
