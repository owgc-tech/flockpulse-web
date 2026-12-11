-- FP-315: event_attendees follows group join and leave (migration 20261210000095),
-- and member removal and group deletion clean up upcoming events.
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

  -- T15 / T16 and the removal, deletion, target-edit and empty-target rules are in part 2.

  -- Tenant isolation, after everything above.
  PERFORM pg_temp.chk('T1 tenant B event never receives a tenant A member',
                      NOT EXISTS (SELECT 1 FROM event_attendees WHERE tenant_id = tb)
                      AND NOT EXISTS (SELECT 1 FROM event_attendees ea JOIN events e ON e.id = ea.event_id
                                      WHERE e.tenant_id <> ea.tenant_id));

  -- T13 (PUBLIC is grantee 0 in the ACL); the three newer functions are checked in part 2
  PERFORM pg_temp.chk('T13 anon cannot execute', NOT has_function_privilege('anon', fn, 'EXECUTE'));
  PERFORM pg_temp.chk('T13 authenticated cannot execute', NOT has_function_privilege('authenticated', fn, 'EXECUTE'));
  PERFORM pg_temp.chk('T13 PUBLIC cannot execute',
    NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                WHERE p.oid = fn::regprocedure AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'));
END
$test$;

-- ================================================================ part 2: removal and deletion

CREATE FUNCTION pg_temp.target(p_event uuid) RETURNS jsonb LANGUAGE sql AS
$$ SELECT target FROM public.events WHERE id = p_event $$;

CREATE FUNCTION pg_temp.tgt(p_groups uuid[], p_members uuid[] DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS
$$ SELECT jsonb_build_object('group_ids', to_jsonb(p_groups), 'member_ids', to_jsonb(p_members)) $$;

CREATE FUNCTION pg_temp.invited(p_event uuid) RETURNS uuid[] LANGUAGE sql AS
$$ SELECT COALESCE(array_agg(member_id ORDER BY member_id), '{}') FROM public.event_attendees WHERE event_id = p_event $$;

CREATE FUNCTION pg_temp.sorted(VARIADIC p uuid[]) RETURNS uuid[] LANGUAGE sql AS
$$ SELECT array_agg(x ORDER BY x) FROM unnest(p) x $$;

DO $test2$
DECLARE
  t uuid := gen_random_uuid();  other uuid := gen_random_uuid();
  ev uuid; ga uuid := gen_random_uuid(); gb uuid := gen_random_uuid(); gdead uuid := gen_random_uuid();
  gt uuid := gen_random_uuid();
  actor uuid; gone uuid; stay uuid; dual uuid; named uuid;
  s_group uuid; s_named uuid; s_solo uuid; d_solo uuid; c_solo uuid; r_solo uuid; p_solo uuid; x_other uuid;
  s_ga uuid; s_gab uuid; s_ga_named uuid; d_ga uuid; c_ga uuid; r_ga uuid; p_ga uuid;
  e_edit uuid; e_empty uuid; d_empty uuid; typed_s uuid; typed_g uuid; v_type uuid; v_row record;
  v_before jsonb; v_err text; v_version int;
BEGIN
  INSERT INTO tenants (id, name) VALUES (t, 'FP315 C'), (other, 'FP315 D');
  SELECT id INTO ev FROM groups WHERE tenant_id = t AND system_key = 'EVERYONE';
  INSERT INTO groups (id, tenant_id, name) VALUES (ga, t, 'GA'), (gb, t, 'GB'), (gdead, t, 'GDEAD'), (gt, t, 'GT');
  INSERT INTO event_types (tenant_id, name, code) VALUES (t, 'FP315', 'FP315'), (other, 'FP315', 'FP315');
  actor := pg_temp.member(t, gen_random_uuid());
  gone  := pg_temp.member(t, gen_random_uuid());
  stay  := pg_temp.member(t, gen_random_uuid());
  dual  := pg_temp.member(t, gen_random_uuid());
  named := pg_temp.member(t, gen_random_uuid());

  -- ---------------- rule 3: removed from the community
  s_group := pg_temp.event(t, 's_group', 'DRAFT', '5 days', ARRAY[ev]);
  s_named := pg_temp.event(t, 's_named', 'DRAFT', '5 days', ARRAY[ev], ARRAY[gone, stay]);
  s_solo  := pg_temp.event(t, 's_solo',  'DRAFT', '5 days', '{}', ARRAY[gone]);
  UPDATE events SET status = 'SCHEDULED' WHERE id IN (s_group, s_named, s_solo);
  d_solo := pg_temp.event(t, 'd_solo', 'DRAFT',     '5 days',   '{}', ARRAY[gone, stay]);
  c_solo := pg_temp.event(t, 'c_solo', 'CANCELLED', '5 days',   '{}', ARRAY[gone]);
  r_solo := pg_temp.event(t, 'r_solo', 'SCHEDULED', '-1 hour',  '{}', ARRAY[gone]);
  p_solo := pg_temp.event(t, 'p_solo', 'SCHEDULED', '-10 days', '{}', ARRAY[gone]);
  INSERT INTO event_attendees (tenant_id, event_id, member_id) VALUES (t, c_solo, gone), (t, r_solo, gone), (t, p_solo, gone);
  x_other := pg_temp.event(other, 'x_other', 'SCHEDULED', '5 days', '{}', ARRAY[gone]);
  PERFORM pg_temp.chk('R3 setup: member is on the upcoming rosters', gone = ANY(pg_temp.invited(s_solo)) AND gone = ANY(pg_temp.invited(s_group)));

  PERFORM public.remove_member(t, gone, 'DEACTIVATED');

  PERFORM pg_temp.chk('T16 removed member leaves an event they were named on (roster and target)',
    NOT gone = ANY(pg_temp.invited(s_named)) AND pg_temp.target(s_named) = pg_temp.tgt(ARRAY[ev], ARRAY[stay]));
  PERFORM pg_temp.chk('R3 removed member leaves an event invited by group', NOT gone = ANY(pg_temp.invited(s_group)));
  PERFORM pg_temp.chk('R3 individuals-only SCHEDULED event: roster and target emptied',
    pg_temp.invited(s_solo) = '{}' AND pg_temp.target(s_solo) = pg_temp.tgt('{}'));
  PERFORM pg_temp.chk('R3 DRAFT target loses only the removed member', pg_temp.target(d_solo) = pg_temp.tgt('{}', ARRAY[stay]));
  PERFORM pg_temp.chk('R3 others stay invited', stay = ANY(pg_temp.invited(s_named)) AND stay = ANY(pg_temp.invited(s_group)));
  PERFORM pg_temp.chk('R3 CANCELLED, started and past events unchanged',
    pg_temp.target(c_solo) = pg_temp.tgt('{}', ARRAY[gone]) AND pg_temp.invited(c_solo) = ARRAY[gone]
    AND pg_temp.target(r_solo) = pg_temp.tgt('{}', ARRAY[gone]) AND pg_temp.invited(r_solo) = ARRAY[gone]
    AND pg_temp.target(p_solo) = pg_temp.tgt('{}', ARRAY[gone]) AND pg_temp.invited(p_solo) = ARRAY[gone]);
  PERFORM pg_temp.chk('R3 other tenant event unchanged', pg_temp.target(x_other) = pg_temp.tgt('{}', ARRAY[gone]));

  -- ---------------- rule 4: group deleted
  INSERT INTO assignments (tenant_id, member_id, group_id, assignment_type)
  VALUES (t, stay, ga, 'GROUP'), (t, dual, ga, 'GROUP'), (t, dual, gb, 'GROUP'), (t, named, ga, 'GROUP');
  s_ga       := pg_temp.event(t, 's_ga',       'DRAFT', '5 days', ARRAY[ga]);
  s_gab      := pg_temp.event(t, 's_gab',      'DRAFT', '5 days', ARRAY[ga, gb]);
  s_ga_named := pg_temp.event(t, 's_ga_named', 'DRAFT', '5 days', ARRAY[ga], ARRAY[named]);
  UPDATE events SET status = 'SCHEDULED' WHERE id IN (s_ga, s_gab, s_ga_named);
  d_ga := pg_temp.event(t, 'd_ga', 'DRAFT',     '5 days',   ARRAY[ga, gb]);
  c_ga := pg_temp.event(t, 'c_ga', 'CANCELLED', '5 days',   ARRAY[ga]);
  r_ga := pg_temp.event(t, 'r_ga', 'SCHEDULED', '-1 hour',  ARRAY[ga]);
  p_ga := pg_temp.event(t, 'p_ga', 'SCHEDULED', '-10 days', ARRAY[ga]);
  INSERT INTO event_attendees (tenant_id, event_id, member_id) VALUES (t, c_ga, stay), (t, r_ga, stay), (t, p_ga, stay);

  PERFORM public.soft_delete_group_with_audit(ga, t, actor);

  PERFORM pg_temp.chk('T15 deleted group: out of the target, members off the roster',
    pg_temp.target(s_ga) = pg_temp.tgt('{}') AND pg_temp.invited(s_ga) = '{}');
  PERFORM pg_temp.chk('R4 covered by another targeted group, stays; others go',
    pg_temp.target(s_gab) = pg_temp.tgt(ARRAY[gb]) AND pg_temp.invited(s_gab) = ARRAY[dual]);
  PERFORM pg_temp.chk('R4 covered by name, stays; others go',
    pg_temp.target(s_ga_named) = pg_temp.tgt('{}', ARRAY[named]) AND pg_temp.invited(s_ga_named) = ARRAY[named]);
  PERFORM pg_temp.chk('R4 DRAFT target loses the group', pg_temp.target(d_ga) = pg_temp.tgt(ARRAY[gb]));
  PERFORM pg_temp.chk('R4 CANCELLED, started and past events unchanged',
    pg_temp.target(c_ga) = pg_temp.tgt(ARRAY[ga]) AND pg_temp.invited(c_ga) = ARRAY[stay]
    AND pg_temp.target(r_ga) = pg_temp.tgt(ARRAY[ga]) AND pg_temp.invited(r_ga) = ARRAY[stay]
    AND pg_temp.target(p_ga) = pg_temp.tgt(ARRAY[ga]) AND pg_temp.invited(p_ga) = ARRAY[stay]);

  -- ---------------- target edits (FP-156) with a stale form, and ordinary edits
  e_edit := pg_temp.event(t, 'e_edit', 'DRAFT', '5 days', ARRAY[gb]);
  UPDATE events SET status = 'SCHEDULED' WHERE id = e_edit;
  PERFORM public.update_event_with_audit(e_edit, t,
    jsonb_build_object('target', pg_temp.tgt(ARRAY[ga, gb], ARRAY[gone, stay])), actor);
  PERFORM pg_temp.chk('FP-156 stale save cannot put back a removed member or deleted group',
    pg_temp.target(e_edit) = pg_temp.tgt(ARRAY[gb], ARRAY[stay])
    AND pg_temp.invited(e_edit) = pg_temp.sorted(dual, stay));
  PERFORM public.update_event_with_audit(e_edit, t, jsonb_build_object('target', pg_temp.tgt('{}', ARRAY[named])), actor);
  PERFORM pg_temp.chk('FP-156 ordinary target edit still resyncs the roster', pg_temp.invited(e_edit) = ARRAY[named]);
  SELECT * INTO v_row FROM public.insert_event_with_audit(
    t, (SELECT id FROM event_types WHERE tenant_id = t AND code = 'FP315'), 'ins', now() + interval '5 days',
    now() + interval '6 days', 'Hall', '1 Test St', pg_temp.tgt(ARRAY[ga], ARRAY[gone]), NULL, NULL, NULL, NULL, NULL, NULL, false, actor);
  PERFORM pg_temp.chk('FP-156 creating from a stale form drops them too', v_row.target = pg_temp.tgt('{}'));

  -- ---------------- empty target
  PERFORM public.update_event_with_audit(e_edit, t, jsonb_build_object('target', pg_temp.tgt('{}'), 'name', 'e_edit2'), actor);
  PERFORM pg_temp.chk('EMPTY saving a SCHEDULED event with an empty target works',
    pg_temp.target(e_edit) = pg_temp.tgt('{}') AND pg_temp.invited(e_edit) = '{}');
  d_empty := pg_temp.event(t, 'd_empty', 'DRAFT', '5 days', '{}');
  UPDATE events SET status = 'SCHEDULED' WHERE id = d_empty;
  PERFORM pg_temp.chk('EMPTY publishing an empty DRAFT works and invites nobody', pg_temp.invited(d_empty) = '{}');

  -- ---------------- soft-deleted event type must not block removal or group deletion
  INSERT INTO event_types (tenant_id, name, code) VALUES (t, 'Old', 'OLD') RETURNING id INTO v_type;
  typed_s := pg_temp.event(t, 'typed_s', 'DRAFT', '5 days', '{}', ARRAY[dual], v_type);
  typed_g := pg_temp.event(t, 'typed_g', 'DRAFT', '5 days', ARRAY[gt], '{}', v_type);
  UPDATE events SET status = 'SCHEDULED' WHERE id IN (typed_s, typed_g);
  UPDATE event_types SET deleted_at = now() WHERE id = v_type;
  v_err := NULL;
  BEGIN
    PERFORM public.remove_member(t, dual, 'DEACTIVATED');
    PERFORM public.soft_delete_group_with_audit(gt, t, actor);
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.chk('TYPE soft-deleted event type does not block removal or group deletion',
    v_err IS NULL AND pg_temp.target(typed_s) = pg_temp.tgt('{}') AND pg_temp.target(typed_g) = pg_temp.tgt('{}'));
  v_err := NULL;
  BEGIN
    UPDATE events SET name = 'x' WHERE id = typed_s;
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  PERFORM pg_temp.chk('TYPE the check still applies to every other update', v_err LIKE '%soft-deleted%');

  PERFORM pg_temp.chk('T13 newer functions closed to anon and authenticated',
    NOT EXISTS (SELECT 1 FROM unnest(ARRAY['strip_removed_from_event_target', 'remove_member_from_upcoming_events',
                                           'remove_group_from_upcoming_events']) f, unnest(ARRAY['anon', 'authenticated']) r
                WHERE has_function_privilege(r, 'public.' || f || '()', 'EXECUTE')));
END
$test2$;

-- ================================================================ part 3: the proposed one-time cleanup
-- Recreates the old state (removed members left behind) with the triggers off, then runs the
-- cleanup statements from DIP-FP-315 as written there. Rolled back with everything else.

ALTER TABLE public.members DISABLE TRIGGER trigger_remove_member_from_upcoming_events;
ALTER TABLE public.events DISABLE TRIGGER trigger_strip_removed_from_event_target;

DO $dirty$
DECLARE t uuid := gen_random_uuid(); m uuid; e uuid;
BEGIN
  INSERT INTO tenants (id, name) VALUES (t, 'FP315 E');
  INSERT INTO event_types (tenant_id, name, code) VALUES (t, 'FP315', 'FP315');
  PERFORM pg_temp.member(t, gen_random_uuid());
  m := pg_temp.member(t, gen_random_uuid());
  e := pg_temp.event(t, 'dirty', 'DRAFT', '5 days', '{}', ARRAY[m]);
  UPDATE events SET status = 'SCHEDULED' WHERE id = e;
  PERFORM public.remove_member(t, m, 'DEACTIVATED');
  PERFORM pg_temp.chk('CLEANUP setup: removed member left on roster and target',
    pg_temp.invited(e) = ARRAY[m] AND pg_temp.target(e) = pg_temp.tgt('{}', ARRAY[m]));
END
$dirty$;

ALTER TABLE public.members ENABLE TRIGGER trigger_remove_member_from_upcoming_events;
ALTER TABLE public.events ENABLE TRIGGER trigger_strip_removed_from_event_target;

-- cleanup begin
SELECT set_config('app.target_cleanup', 'true', true);

DELETE FROM event_attendees ea
USING events e, members m
WHERE e.id = ea.event_id AND m.id = ea.member_id
  AND e.tenant_id = ea.tenant_id AND m.tenant_id = ea.tenant_id
  AND m.deleted_at IS NOT NULL
  AND e.status IN ('DRAFT', 'SCHEDULED') AND e.start_datetime > now();

UPDATE events e SET target = e.target, updated_at = now()
WHERE e.status IN ('DRAFT', 'SCHEDULED') AND e.start_datetime > now()
  AND EXISTS (
    SELECT 1 FROM members m
    WHERE m.tenant_id = e.tenant_id AND m.deleted_at IS NOT NULL
      AND e.target->'member_ids' @> jsonb_build_array(m.id::text));

SELECT set_config('app.target_cleanup', '', true);
-- cleanup end

SELECT pg_temp.chk('CLEANUP nothing left on upcoming events',
  NOT EXISTS (SELECT 1 FROM event_attendees ea JOIN events e ON e.id = ea.event_id JOIN members m ON m.id = ea.member_id
              WHERE m.deleted_at IS NOT NULL AND e.status IN ('DRAFT', 'SCHEDULED') AND e.start_datetime > now())
  AND NOT EXISTS (SELECT 1 FROM events e JOIN members m
                    ON m.tenant_id = e.tenant_id AND e.target->'member_ids' @> jsonb_build_array(m.id::text)
                  WHERE m.deleted_at IS NOT NULL AND e.status IN ('DRAFT', 'SCHEDULED') AND e.start_datetime > now()));

SELECT CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, name FROM fp315_result ORDER BY seq;

DO $$
DECLARE v_failed int; v_total int;
BEGIN
  SELECT count(*) FILTER (WHERE NOT ok), count(*) INTO v_failed, v_total FROM fp315_result;
  IF v_failed > 0 THEN RAISE EXCEPTION '% of % checks FAILED', v_failed, v_total; END IF;
  RAISE NOTICE 'ALL % CHECKS PASSED', v_total;
END $$;

ROLLBACK;
