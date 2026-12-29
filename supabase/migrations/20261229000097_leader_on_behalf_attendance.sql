-- FP-334: a Leader (for assigned members) or an Admin-tier user (for any member) records
-- attendance for a member who cannot self-report. The result is the official attendance row,
-- written directly with confirmation_type 'leader_on_behalf'; the self-report table is not touched.
--
-- APPLY THIS BEFORE MERGING the web PR: the new code calls record_attendance_on_behalf() and
-- relies on the trigger below. It is additive: older code ignores all of it.
-- Idempotent: safe to run more than once.
--
-- Not changed here: admin_override_attendance, resolve_leader_confirmation, submit_self_report_no.

-- ==============================================================
-- SECTION 1: allow 'leader_on_behalf' in attendance.confirmation_type
-- The inline CHECK's name is looked up in pg_constraint rather than guessed: any CHECK on
-- public.attendance that lists both 'leader_confirm' and 'admin_override' is the one.
-- (attendance_non_auto_requires_confirmer_check and the other named checks do not.)
-- ==============================================================

DO $$
DECLARE
  c RECORD;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'public.attendance'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%leader_confirm%'
       AND pg_get_constraintdef(oid) LIKE '%admin_override%'
  LOOP
    EXECUTE format('ALTER TABLE public.attendance DROP CONSTRAINT %I', c.conname);
  END LOOP;
END;
$$;

ALTER TABLE public.attendance
  ADD CONSTRAINT attendance_confirmation_type_check CHECK (
    confirmation_type IN ('leader_confirm', 'leader_reject', 'no_self_report_auto', 'admin_override', 'leader_on_behalf')
  );

-- ==============================================================
-- SECTION 2: record_attendance_on_behalf()
-- One transaction. The audit payload is ids and status only: never the reason, never a name.
-- ==============================================================

CREATE OR REPLACE FUNCTION public.record_attendance_on_behalf(
    p_tenant_id UUID,
    p_event_id UUID,
    p_member_id UUID,
    p_attendance_status TEXT,
    p_actor_member_id UUID,
    p_reason TEXT
)
RETURNS TABLE (attendance_id UUID, version INT, confirmed_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_confirmed_at TIMESTAMPTZ := now();
  v_note TEXT := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_row attendance%ROWTYPE;
BEGIN
  IF p_attendance_status IS NULL OR p_attendance_status NOT IN ('ATTENDED', 'DID_NOT_ATTEND') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR';
  END IF;

  -- Same key as the trigger on member_attendance_reports: a self-report and a record on behalf
  -- for the same (event, member) can never run at the same time.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_event_id::text || ':' || p_member_id::text, 0));

  IF p_actor_member_id = p_member_id THEN
    RAISE EXCEPTION 'FORBIDDEN_SCOPE';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM event_attendees ea
      JOIN members m ON m.id = ea.member_id AND m.tenant_id = ea.tenant_id
     WHERE ea.tenant_id = p_tenant_id AND ea.event_id = p_event_id AND ea.member_id = p_member_id
       AND m.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN_SCOPE';
  END IF;

  IF EXISTS (
    SELECT 1 FROM member_attendance_reports r
     WHERE r.tenant_id = p_tenant_id AND r.event_id = p_event_id AND r.member_id = p_member_id
  ) OR EXISTS (
    SELECT 1 FROM attendance a
     WHERE a.tenant_id = p_tenant_id AND a.event_id = p_event_id AND a.member_id = p_member_id
  ) THEN
    RAISE EXCEPTION 'CONFIRMATION_NOT_ALLOWED: Attendance for this event has already been recorded.';
  END IF;

  IF p_attendance_status = 'DID_NOT_ATTEND' AND v_note IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR';
  END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 1000 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR';
  END IF;

  INSERT INTO attendance (
    tenant_id, event_id, member_id, attendance_status, self_report_id,
    confirmed_by, confirmed_at, confirmation_type, leader_note, version
  ) VALUES (
    p_tenant_id, p_event_id, p_member_id, p_attendance_status, NULL,
    p_actor_member_id, v_confirmed_at, 'leader_on_behalf', v_note, 1
  )
  RETURNING * INTO v_row;

  PERFORM write_audit_log(p_tenant_id, 'attendance', v_row.id, 'leader_on_behalf', p_actor_member_id, NULL,
    jsonb_build_object(
      'id', v_row.id, 'event_id', p_event_id, 'member_id', p_member_id,
      'attendance_status', p_attendance_status, 'confirmation_type', 'leader_on_behalf'
    ));

  PERFORM sync_talk_completion_for_attendance(p_tenant_id, p_event_id, p_member_id, p_attendance_status, v_confirmed_at);

  RETURN QUERY SELECT v_row.id, v_row.version, v_confirmed_at;
END;
$$;

REVOKE ALL ON FUNCTION public.record_attendance_on_behalf(UUID, UUID, UUID, TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_attendance_on_behalf(UUID, UUID, UUID, TEXT, UUID, TEXT) TO service_role;

-- ==============================================================
-- SECTION 3: a self-report cannot be created once attendance exists for (event, member)
-- Takes the same advisory lock as record_attendance_on_behalf(), then refuses. So:
--  * a report inserted first holds the lock until commit, and record_attendance_on_behalf() then
--    sees the report and refuses;
--  * attendance recorded first makes the report insert raise ATTENDANCE_ALREADY_RECORDED;
--  * resolve_leader_confirmation() (needs an existing report) and submit_self_report_no()
--    (report first, attendance second, one transaction holding the lock) can no longer hit the
--    attendance unique index.
-- Trigger functions need no EXECUTE grant at fire time.
-- ==============================================================

CREATE OR REPLACE FUNCTION public.block_report_when_attendance_recorded()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.event_id::text || ':' || NEW.member_id::text, 0));
  IF EXISTS (
    SELECT 1 FROM attendance a
     WHERE a.tenant_id = NEW.tenant_id AND a.event_id = NEW.event_id AND a.member_id = NEW.member_id
  ) THEN
    RAISE EXCEPTION 'ATTENDANCE_ALREADY_RECORDED';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.block_report_when_attendance_recorded() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trigger_block_report_when_attendance_recorded ON public.member_attendance_reports;
CREATE TRIGGER trigger_block_report_when_attendance_recorded
BEFORE INSERT ON public.member_attendance_reports
FOR EACH ROW EXECUTE FUNCTION public.block_report_when_attendance_recorded();
