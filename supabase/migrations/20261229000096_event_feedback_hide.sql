-- FP-333: Admin tier can hide and unhide a post-event feedback comment.
--
-- APPLY THIS BEFORE MERGING the web PR: the new code calls set_event_feedback_hidden()
-- and reads event_feedback.is_hidden. Old code ignores the new column, so applying the
-- migration alone is safe.
--
-- is_hidden is a BOOLEAN, not a timestamp: event_feedback keeps holding no author, no date
-- and no time (FP-257). When a comment was hidden, and by whom, is in the audit log.
-- No new table, so no new tenant-scope trigger is needed (the FP-257 trigger on
-- event_feedback still runs on every UPDATE).
-- Idempotent: safe to run more than once.

ALTER TABLE public.event_feedback ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN NOT NULL DEFAULT false;

-- One transaction: lock the row, then change the flag and write the audit entry.
-- Hiding a hidden comment (or unhiding a visible one) changes nothing and writes no audit entry.
-- The audit payload is ids and the flag only: no feedback text, no star rating.
CREATE OR REPLACE FUNCTION public.set_event_feedback_hidden(
    p_tenant_id UUID,
    p_feedback_id UUID,
    p_hidden BOOLEAN,
    p_actor_member_id UUID
)
RETURNS TABLE (id UUID, is_hidden BOOLEAN, changed BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_id UUID;
  v_event_id UUID;
  v_current BOOLEAN;
BEGIN
  SELECT ef.id, ef.event_id, ef.is_hidden
    INTO v_id, v_event_id, v_current
    FROM event_feedback ef
   WHERE ef.id = p_feedback_id AND ef.tenant_id = p_tenant_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND_IN_TENANT';
  END IF;

  IF v_current = p_hidden THEN
    RETURN QUERY SELECT v_id, v_current, false;
    RETURN;
  END IF;

  UPDATE event_feedback ef SET is_hidden = p_hidden WHERE ef.id = v_id;

  PERFORM public.write_audit_log(
    p_tenant_id, 'event_feedback', v_id,
    CASE WHEN p_hidden THEN 'hide' ELSE 'unhide' END,
    p_actor_member_id, NULL,
    jsonb_build_object('id', v_id, 'event_id', v_event_id, 'is_hidden', p_hidden)
  );

  RETURN QUERY SELECT v_id, p_hidden, true;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.set_event_feedback_hidden(UUID, UUID, BOOLEAN, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_event_feedback_hidden(UUID, UUID, BOOLEAN, UUID) TO service_role;
