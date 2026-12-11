-- FP-315: event_attendees follows group join and leave (migration 20261210000095).
--
-- LOCAL DATABASE ONLY (CLAUDE.md, FP-263). An SQL file cannot call assertLocalDb(), so run it
-- through the local container, which cannot reach a hosted project:
--
--   docker exec -i supabase_db_flockpulse-web psql -U postgres -d postgres -v ON_ERROR_STOP=1 \
--     < scripts/test-fp315-roster-sync.sql
--
-- Everything happens in one transaction that is rolled back. Any failed check ends with an error.

BEGIN;

CREATE TEMP TABLE fp315_result (seq serial, name text, ok boolean) ON COMMIT DROP;

CREATE FUNCTION pg_temp.chk(p_name text, p_ok boolean) RETURNS void LANGUAGE sql AS
$$ INSERT INTO fp315_result (name, ok) VALUES (p_name, COALESCE(p_ok, FALSE)) $$;

-- Names of the events a member is on the roster of, sorted.
CREATE FUNCTION pg_temp.roster(p_member uuid) RETURNS text LANGUAGE sql AS
$$ SELECT COALESCE(string_agg(e.name, ',' ORDER BY e.name), '')
   FROM public.event_attendees ea JOIN public.events e ON e.id = ea.event_id
   WHERE ea.member_id = p_member $$;

CREATE FUNCTION pg_temp.member(p_tenant uuid, p_member uuid) RETURNS uuid LANGUAGE plpgsql AS
$$
BEGIN
  INSERT INTO auth.users (id) VALUES (p_member);
  INSERT INTO public.members (id, tenant_id, user_id, email, role, first_name, last_name, gender, marital_status)
  VALUES (p_member, p_tenant, p_member, p_member::text || '@fp315.invalid', 'MEMBER', 'Test', 'Member', 'MALE', 'SINGLE');
  RETURN p_member;
END $$;

CREATE FUNCTION pg_temp.event(
  p_tenant uuid, p_name text, p_status text, p_start interval,
  p_groups uuid[], p_members uuid[] DEFAULT '{}', p_type uuid DEFAULT NULL
) RETURNS uuid LANGUAGE sql AS
$$
  INSERT INTO public.events (tenant_id, event_type_id, name, status, start_datetime, end_datetime,
                             location_name, location_address, target)
  VALUES (p_tenant,
          COALESCE(p_type, (SELECT id FROM public.event_types WHERE tenant_id = p_tenant AND code = 'FP315')),
          p_name, p_status, now() + p_start, now() + p_start + interval '1 day', 'Hall', '1 Test St',
          jsonb_build_object('group_ids', to_jsonb(p_groups), 'member_ids', to_jsonb(p_members)))
  RETURNING id
$$;

DO $test$
DECLARE
  ta uuid := gen_random_uuid();  tb uuid := gen_random_uuid();
  ev_a uuid; ev_b uuid;                      -- Everyone groups
  g1 uuid := gen_random_uuid();  g2 uuid := gen_random_uuid();  g3 uuid := gen_random_uuid();
  m1 uuid := gen_random_uuid();  m2 uuid := gen_random_uuid();  m3 uuid := gen_random_uuid();
  m4 uuid := gen_random_uuid();  m5 uuid := gen_random_uuid();
  m6 uuid := gen_random_uuid();  m7 uuid := gen_random_uuid();  m8 uuid := gen_random_uuid();
  ann_type uuid;
  e_named uuid; e_started uuid; e_past uuid; e_g1 uuid;
  v_before text; v_err text; v_rsvp_before jsonb; v_count int;
  fn constant text := 'public.sync_event_roster_on_group_assignment()';
BEGIN
  INSERT INTO tenants (id, name) VALUES (ta, 'FP315 A'), (tb, 'FP315 B');
  SELECT id INTO ev_a FROM groups WHERE tenant_id = ta AND system_key = 'EVERYONE';
  SELECT id INTO ev_b FROM groups WHERE tenant_id = tb AND system_key = 'EVERYONE';
  INSERT INTO groups (id, tenant_id, name) VALUES (g1, ta, 'G1'), (g2, ta, 'G2'), (g3, ta, 'G3');
  INSERT INTO event_types (tenant_id, name, code) VALUES (ta, 'FP315', 'FP315'), (tb, 'FP315', 'FP315');
  SELECT id INTO ann_type FROM event_types WHERE tenant_id = ta AND code <> 'FP315' AND name ILIKE '%announcement%' LIMIT 1;
  PERFORM pg_temp.chk('setup: Everyone groups and announcement type exist',
                      ev_a IS NOT NULL AND ev_b IS NOT NULL AND ann_type IS NOT NULL);

  PERFORM pg_temp.event(ta, 'ev_future',     'SCHEDULED', '7 days',   ARRAY[ev_a]);
  PERFORM pg_temp.event(ta, 'ev_announce',   'SCHEDULED', '2 days',   ARRAY[ev_a], '{}', ann_type);
  PERFORM pg_temp.event(ta, 'ev_draft',      'DRAFT',     '7 days',   ARRAY[ev_a]);
  PERFORM pg_temp.event(ta, 'ev_cancelled',  'CANCELLED', '7 days',   ARRAY[ev_a]);
  e_started := pg_temp.event(ta, 'ev_started', 'SCHEDULED', '-1 hour',  ARRAY[ev_a, g1]);
  e_past    := pg_temp.event(ta, 'ev_past',    'SCHEDULED', '-10 days', ARRAY[ev_a, g1]);
  e_g1      := pg_temp.event(ta, 'g1_only',    'SCHEDULED', '7 days',   ARRAY[g1]);
  PERFORM pg_temp.event(ta, 'g1_or_g2',      'SCHEDULED', '7 days',   ARRAY[g1, g2]);
  PERFORM pg_temp.event(ta, 'g3_only',       'SCHEDULED', '7 days',   ARRAY[g3]);
  -- Tenant B, with tenant A's group id in its target.
  PERFORM pg_temp.event(tb, 'other_tenant',  'SCHEDULED', '7 days',   ARRAY[ev_b, ev_a, g1]);

  -- T1
  PERFORM pg_temp.member(ta, m1);
  PERFORM pg_temp.chk('T1 new member gets only future SCHEDULED Everyone events, announcement included',
                      pg_temp.roster(m1) = 'ev_announce,ev_future');

  -- T2
  INSERT INTO assignments (tenant_id, member_id, group_id, assignment_type) VALUES (ta, m1, g1, 'GROUP');
  PERFORM pg_temp.chk('T2 joining G1 invites to G1 future events only',
                      pg_temp.roster(m1) = 'ev_announce,ev_future,g1_only,g1_or_g2');

  -- T3 / T3b / T7
  INSERT INTO assignments (tenant_id, member_id, group_id, assignment_type) VALUES (ta, m1, g2, 'GROUP');
  INSERT INTO rsvps (tenant_id, event_id, member_id, rsvp_status) VALUES (ta, e_g1, m1, 'YES');
  SELECT to_jsonb(r) INTO v_rsvp_before FROM rsvps r WHERE member_id = m1 AND event_id = e_g1;
  UPDATE assignments SET deleted_at = now() WHERE member_id = m1 AND group_id = g1 AND deleted_at IS NULL;
  PERFORM pg_temp.chk('T3 leaving G1 removes from the event only G1 covered',
                      pg_temp.roster(m1) = 'ev_announce,ev_future,g1_or_g2');
  PERFORM pg_temp.chk('T3b still in another targeted group (G2), stays',
                      pg_temp.roster(m1) LIKE '%g1_or_g2%');
  PERFORM pg_temp.chk('T7 RSVP row is untouched by leaving',
                      (SELECT to_jsonb(r) FROM rsvps r WHERE member_id = m1 AND event_id = e_g1) = v_rsvp_before);

  -- T4
  PERFORM pg_temp.member(ta, m2);
  e_named := pg_temp.event(ta, 'g3_named', 'SCHEDULED', '7 days', ARRAY[g3], ARRAY[m2]);
  INSERT INTO assignments (tenant_id, member_id, group_id, assignment_type) VALUES (ta, m2, g3, 'GROUP');
  UPDATE assignments SET deleted_at = now() WHERE member_id = m2 AND group_id = g3 AND deleted_at IS NULL;
  PERFORM pg_temp.chk('T4 named in target.member_ids, stays after leaving',
                      pg_temp.roster(m2) = 'ev_announce,ev_future,g3_named');

  -- T5
  UPDATE assignments SET deleted_at = NULL WHERE member_id = m1 AND group_id = g1;
  PERFORM pg_temp.chk('T5 restoring a soft-deleted assignment re-invites',
                      pg_temp.roster(m1) = 'ev_announce,ev_future,g1_only,g1_or_g2');

  -- T6: roster row already exists for g1_or_g2 (via G2); leave and rejoin G1 twice more.
  FOR i IN 1..2 LOOP
    UPDATE assignments SET deleted_at = now() WHERE member_id = m1 AND group_id = g1 AND deleted_at IS NULL;
    INSERT INTO assignments (tenant_id, member_id, group_id, assignment_type) VALUES (ta, m1, g1, 'GROUP');
  END LOOP;
  SELECT count(*) INTO v_count FROM (
    SELECT event_id FROM event_attendees WHERE member_id = m1 GROUP BY event_id HAVING count(*) > 1) d;
  PERFORM pg_temp.chk('T6 rejoining twice leaves exactly one row per event, no error',
                      v_count = 0 AND pg_temp.roster(m1) = 'ev_announce,ev_future,g1_only,g1_or_g2');

  -- T8
  v_before := pg_temp.roster(m2);
  INSERT INTO assignments (tenant_id, member_id, leader_member_id, assignment_type) VALUES (ta, m2, m1, 'LEADER');
  PERFORM pg_temp.chk('T8 adding a LEADER assignment does nothing', pg_temp.roster(m2) = v_before);
  UPDATE assignments SET deleted_at = now() WHERE member_id = m2 AND assignment_type = 'LEADER';
  PERFORM pg_temp.chk('T8 removing a LEADER assignment does nothing', pg_temp.roster(m2) = v_before);

  -- T10 (before any removal: the Everyone-on-deactivation trigger leaves the bypass flag on
  -- for the rest of its transaction)
  PERFORM set_config('app.bypass_system_group_guard', '', true);
  v_before := pg_temp.roster(m1);
  v_err := NULL;
  BEGIN
    UPDATE assignments SET deleted_at = now() WHERE member_id = m1 AND group_id = ev_a AND deleted_at IS NULL;
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.chk('T10 manual removal from Everyone refused, roster unchanged',
                      v_err LIKE '%SYSTEM_MANAGED_GROUP%' AND pg_temp.roster(m1) = v_before);

  -- T14
  INSERT INTO auth.users (id) VALUES (m3), (m4), (m5);
  INSERT INTO members (id, tenant_id, user_id, email, role, first_name, last_name, gender, marital_status)
  SELECT x, ta, x, x::text || '@fp315.invalid', 'MEMBER', 'Test', 'Member', 'MALE', 'SINGLE'
  FROM unnest(ARRAY[m3, m4, m5]) x;
  PERFORM pg_temp.chk('T14 three members inserted in one statement are all invited',
                      pg_temp.roster(m3) = 'ev_announce,ev_future'
                      AND pg_temp.roster(m4) = 'ev_announce,ev_future'
                      AND pg_temp.roster(m5) = 'ev_announce,ev_future');

  -- T9
  INSERT INTO event_attendees (tenant_id, event_id, member_id) VALUES (ta, e_started, m1), (ta, e_past, m1);
  PERFORM public.remove_member(ta, m1, 'DEACTIVATED');
  PERFORM pg_temp.chk('T9 remove_member() clears upcoming rosters, keeps started and past',
                      pg_temp.roster(m1) = 'ev_past,ev_started');

  -- T12: a deactivated member given a GROUP assignment directly.
  INSERT INTO assignments (tenant_id, member_id, group_id, assignment_type) VALUES (ta, m1, g3, 'GROUP');
  PERFORM pg_temp.chk('T12 a deactivated member is never invited', pg_temp.roster(m1) = 'ev_past,ev_started');

  -- T15: deleting a group retires its assignments, so the leave rule applies.
  PERFORM pg_temp.member(ta, m6);
  INSERT INTO assignments (tenant_id, member_id, group_id, assignment_type) VALUES (ta, m6, g3, 'GROUP');
  PERFORM pg_temp.chk('T15 setup: member is on the G3 events', pg_temp.roster(m6) LIKE '%g3_only%');
  PERFORM pg_temp.member(ta, m7);
  PERFORM public.soft_delete_group_with_audit(g3, ta, m7);
  PERFORM pg_temp.chk('T15 soft_delete_group_with_audit() takes members off that group''s upcoming events',
                      pg_temp.roster(m6) = 'ev_announce,ev_future');

  -- T16: current behaviour, per the "named in target.member_ids" exception.
  PERFORM pg_temp.member(ta, m8);
  PERFORM pg_temp.event(ta, 'g2_named', 'SCHEDULED', '7 days', ARRAY[g2], ARRAY[m8]);
  INSERT INTO assignments (tenant_id, member_id, group_id, assignment_type) VALUES (ta, m8, g2, 'GROUP');
  PERFORM public.remove_member(ta, m8, 'DEACTIVATED');
  PERFORM pg_temp.chk('T16 a removed member named directly on an event STAYS on its roster',
                      pg_temp.roster(m8) = 'g2_named');

  -- Tenant isolation, after everything above.
  PERFORM pg_temp.chk('T1 tenant B event never receives a tenant A member',
                      NOT EXISTS (SELECT 1 FROM event_attendees WHERE tenant_id = tb)
                      AND NOT EXISTS (SELECT 1 FROM event_attendees ea JOIN events e ON e.id = ea.event_id
                                      WHERE e.tenant_id <> ea.tenant_id));

  -- T13 (PUBLIC is grantee 0 in the ACL)
  PERFORM pg_temp.chk('T13 anon cannot execute', NOT has_function_privilege('anon', fn, 'EXECUTE'));
  PERFORM pg_temp.chk('T13 authenticated cannot execute', NOT has_function_privilege('authenticated', fn, 'EXECUTE'));
  PERFORM pg_temp.chk('T13 PUBLIC cannot execute',
    NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                WHERE p.oid = fn::regprocedure AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'));
END
$test$;

SELECT CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, name FROM fp315_result ORDER BY seq;

DO $$
DECLARE v_failed int; v_total int;
BEGIN
  SELECT count(*) FILTER (WHERE NOT ok), count(*) INTO v_failed, v_total FROM fp315_result;
  IF v_failed > 0 THEN RAISE EXCEPTION '% of % checks FAILED', v_failed, v_total; END IF;
  RAISE NOTICE 'ALL % CHECKS PASSED', v_total;
END $$;

ROLLBACK;
