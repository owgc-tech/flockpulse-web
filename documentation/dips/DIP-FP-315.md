# DIP — FP-315 (Web): group join/leave keeps the invited roster (event_attendees) in step

> Replaces nothing. First DIP for FP-315. Send to CC-web only. Branch off CURRENT `dev`; open the PR with `gh pr create --base dev`; do NOT stack; do NOT merge; do NOT apply anything to a remote database.

## Revision 1 (2026-12-10, Joseph, after review of PR #282)
Overrides the first version where they differ, including "named members stay invited" on removal and "do not edit the SQL":
- A member removed from the community comes off upcoming rosters and out of `target.member_ids`, whether invited by group or by name, including events that target only individuals.
- A deleted group comes out of upcoming `target.group_ids`; its members come off the roster unless another targeted group or their name still covers them.
- Both apply to DRAFT and SCHEDULED events that have not started. CANCELLED, started and past events are unchanged.
- Leaving a group without leaving the community is unchanged: a member also named on the event stays invited.
- Target edits must not conflict with FP-156, and an event left with an empty target must still save, publish and display.

## Not covered — deliberately excluded
- **Mobile repo:** no change. The phone reads the roster through the existing API; new invitations show on its next refresh.
- **Backfill** of people who already joined late and missed events: not in this DIP (Joseph decides after the trigger ships; it would be a separate previewed, idempotent query). The cleanup for already-removed members is proposed below and is not run.
- **Mobile target requirement:** the mobile create and edit screens require at least one group or member, so an event emptied by a removal needs a new target before it can be saved there. Not changed.
- **`event_series.target`:** read only when a series is created, so it is not cleaned.
- **Notifications / push:** no new notification is introduced. See Grounding Check item 9 (verify nothing already reacts to `event_attendees` inserts).
- **No change** to `handle_event_scheduling()`, `update_event_with_audit()`, `remove_member()`, the Everyone triggers, or any existing migration. No app (TypeScript) change. The one existing function replaced is `validate_event_event_type_id()` (section E of the migration).

## Story Summary
Today the invited roster `event_attendees` is filled only when an event goes DRAFT to SCHEDULED and when a scheduled event's target is edited (FP-156). Joining or leaving a group only changes `assignments`. So a member who joins Everyone after an event was published is never invited, and a member who leaves a group stays invited. Joseph's workaround is to remove and re-add the group on every event for every new joiner. This story adds database triggers so the roster and event targets follow group membership, member removal and group deletion, for events that have not started.

**Rules (decided by Joseph, 2026-12-10).** "Upcoming" means `start_datetime > now()`, same tenant, status DRAFT or SCHEDULED. CANCELLED, started and past events are never changed.
- Join a group (insert, or `deleted_at` back to NULL): invited to upcoming SCHEDULED events that target it (announcements included).
- Leave a group: taken off those events, UNLESS another active targeted group or `target.member_ids` still covers the member.
- Removed from the community: taken off upcoming rosters and out of `target.member_ids`.
- Group deleted: the group comes out of upcoming `target.group_ids`; its members come off the roster unless covered by another targeted group or by name.
- An event whose target ends up empty keeps its status, with no invitees.
- DRAFT events have no roster. LEADER assignments do nothing. `rsvps` and attendance are not touched.

## Repo Target
Web (`owgc-tech/flockpulse-web`): one SQL migration, this DIP, and a test script. No dependency on the mobile repo. Because it is a database trigger only, merging the PR changes no behavior; behavior changes when Joseph applies the migration in the Supabase SQL Editor.

## Grounding Check
Read by Atlas on 2026-12-10 in a copy of the repo (HEAD `991681f`, "Merge pull request #276 from owgc-tech/dev"; that copy may lag `dev`). **Re-verify every item first against current `dev` and the local database, and say in your report which items you re-verified.**
1. `event_attendees` columns `id, tenant_id, event_id, member_id, created_at`; UNIQUE `(event_id, member_id)`; FKs to events, members, tenants all ON DELETE CASCADE. No triggers on it (read-only check of fpdb-prod).
2. `assignments` columns include `tenant_id, member_id, group_id, leader_member_id, assignment_type ('GROUP'|'LEADER'), deleted_at`; unique index `idx_assignments_unique_active_group (member_id, group_id) WHERE deleted_at IS NULL AND assignment_type='GROUP'`. Live triggers on it: `trigger_block_manual_removal_from_system_group` (BEFORE UPDATE) and `trigger_validate_assignment_tenant` (BEFORE INSERT OR UPDATE). Group membership is soft-deleted only (`softDeleteAssignment` in `src/features/assignments/service.ts` sets `deleted_at`).
3. `events`: `status` CHECK in (`DRAFT`,`SCHEDULED`,`CANCELLED`); `start_datetime`, `end_datetime` NOT NULL; `target jsonb NOT NULL` with `group_ids` and `member_ids` arrays of uuid strings (read in `handle_event_scheduling()` migration 20260708000028 and `update_event_with_audit()` migration 20260719000050).
4. Roster resolution today: `handle_event_scheduling()` (AFTER UPDATE on events, fires only on DRAFT to SCHEDULED) inserts from `assignments` (GROUP, `deleted_at IS NULL`, same tenant) UNION `target.member_ids`. DRAFT events have no roster by design (see the comment above `listEventsForMember()` in `src/features/events/service.ts`).
5. Announcements: `end_datetime = start_datetime + 1 day`, target forced to the tenant's Everyone group (migration 20260810000069).
6. Everyone: new members get a GROUP assignment through `AFTER INSERT ON members` (`add_new_member_to_everyone_group`, migration 20260727000061); `remove_member()` (migration 20261120000087) soft-deletes ALL of the member's assignments in one UPDATE with the system-group bypass flag. AFTER ROW triggers fire after that whole UPDATE statement, so the "still covered by another group" check sees the final state.
7. Tenant safety: no new table. The trigger filters `e.tenant_id = NEW.tenant_id` and `ea.tenant_id = NEW.tenant_id`. `validate_assignment_tenant()` already guarantees the assignment's member and group belong to the assignment's tenant (FP-292, migration 20261202000094).
8. Atomicity: the roster change runs inside the same transaction as the membership change (AFTER ROW trigger), not as separate client calls. No new error code is introduced. API-only (FP-228): the function is SECURITY DEFINER, EXECUTE revoked from PUBLIC, anon, authenticated (trigger functions need no EXECUTE at fire time).
9. **NOT verified, verify first:** (a) whether anything in `src/` or the database reacts to new `event_attendees` rows (push, email, badge counters, reports that cache invited counts); grep consumers (`src/features/events/service.ts`, `src/features/reports/*`, `src/features/announcements/announcement.repository.ts`, `app/api/reports/dashboard/stats/route.ts`) and report any that would change for upcoming events; (b) the live definition of `handle_event_scheduling()` was not diffed against the migration file; (c) the next free migration number: the copy I read ends at `20261202000094`; confirm on current `dev` and renumber if needed (the file name below assumes `20261210000095`).
10. Invariants: this does not touch RSVP, self-report, official attendance or formation. Roster is the invited list only.

**Tested by Atlas (scratch PostgreSQL 16, stand-in schema with the real `validate_assignment_tenant`, system-group guard and Everyone trigger text, and a faithful stand-in for `handle_event_scheduling`):** the SQL below applied verbatim, twice, with no error; 29 checks passed (listed under Implementation Plan step 4). Without the trigger the same new-member test produced 0 roster rows, so the checks are not vacuous. Not tested by Atlas: the real Supabase local stack, the real `remove_member()` function, concurrency.

**Found during implementation (re-verified against `dev` at `b2320a1` and the local database):**
- `soft_delete_group_with_audit()` marks the group, then retires its assignments. The first version's claim that group deletion does not touch `assignments` was wrong.
- `update_event_with_audit()` does not validate target ids, so a form opened before a removal would save the removed ids back. Section B of the migration stops that.
- Event types can be soft-deleted while events use them, and `validate_event_event_type_id()` runs on every event update, which would have made a removal or group deletion fail. Section E fixes that.
- The newest `remove_member()` is in migration `...091`; Everyone is retired by a trigger on `members` before `remove_member()` retires the rest. The newest `handle_event_scheduling()` is in `...067`.

## Implementation Plan
1. Save this DIP verbatim to `documentation/dips/DIP-FP-315.md` first, before anything else. Never append to it afterwards.
2. Branch `feature/FP-315-roster-sync-on-group-membership` off current `dev`.
3. Write the migration file exactly as below (renumber only if needed). Do not change its logic. If you think the logic is wrong, stop and say why in your report instead of editing.
4. Validate locally with the Supabase CLI: `supabase start`, `supabase db reset` (the migration must apply cleanly after all earlier ones), then apply the migration file a second time with psql (must not error). Write `scripts/test-fp315-roster-sync.sql` (force-add: `scripts/` is gitignored) that runs against the local database inside a transaction that rolls back, creating its own tenants, groups, members and events, and checks:
   - T1 new member (Everyone auto-join) is added to future SCHEDULED Everyone events including an announcement, and ONLY those (not DRAFT, CANCELLED, started, past, non-Everyone, other-tenant events; an event in tenant B whose target also lists tenant A's group id must not receive tenant A's member).
   - T2 joining another group invites to that group's future events.
   - T3 leaving removes from those events; T3b still in another targeted group, stays; T4 named directly in `target.member_ids`, stays.
   - T5 restoring a soft-deleted assignment (`deleted_at` back to NULL) re-invites.
   - T6 rejoining twice, or a roster row that already exists: exactly one row, no error.
   - T7 an RSVP row for the member is untouched by leaving.
   - T8 a LEADER assignment does nothing.
   - T9 `SELECT public.remove_member(...)` (real function) takes the member off upcoming rosters but leaves started and past rosters.
   - T10 manual removal from Everyone is still refused (`SYSTEM_MANAGED_GROUP`) and the roster is unchanged.
   - T12 a deactivated member (`deleted_at` set) is never invited. T14 three members inserted in one statement are all invited.
   - T13 `has_function_privilege` is false for PUBLIC, anon and authenticated on the new functions.
   - R3 / T16 removal: invited by group and by name, DRAFT and SCHEDULED, individuals-only events; CANCELLED, started, past and other-tenant events unchanged.
   - R4 / T15 group deletion: target and roster, covered by another group or by name; CANCELLED, started and past unchanged.
   - FP-156: a stale save cannot put removed ids back; an ordinary target edit still resyncs.
   - EMPTY: saving and publishing with an empty target. TYPE: a soft-deleted event type does not block removal or group deletion.
   - CLEANUP: the proposed cleanup statements leave nothing behind.
   Also `scripts/test-fp315-empty-target.ts`: create, publish, edit, read and list an empty-target event through `src/features/events/service.ts`.
5. `npx tsc --noEmit` clean (no TypeScript changes expected). Do not run any migration against a remote project.
6. Commit with the strict format, push, `gh pr create --base dev`. Quote the base in your report.

## Files to Create/Modify
- Create `supabase/migrations/20261210000095_roster_sync_on_group_membership.sql`
- Create `documentation/dips/DIP-FP-315.md` (this file, verbatim, once)
- Create `scripts/test-fp315-roster-sync.sql` (force-add)
- Create `scripts/test-fp315-empty-target.ts` (force-add)
- Modify `scripts/test-fp240-roster-visibility.ts`: a removed member is no longer expected on an upcoming roster (past rosters unchanged)
- Must stay untouched (show `git diff dev <branch> -- <path>` with zero output): every existing file under `supabase/migrations/`, everything under `src/` and `app/`, `package.json`, `package-lock.json`.

## Migration Files (if applicable)
Write to disk, validate locally, NEVER apply to the remote project. Joseph applies it by hand in the Supabase SQL Editor after review. New functions and triggers, plus one replaced function (`validate_event_event_type_id()`, section E). Old code works with it, so the order relative to merge does not matter. Idempotent.

```sql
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
```

Rollback (Joseph, SQL Editor, if ever needed; rosters and targets already changed stay as they are):
```sql
DROP TRIGGER IF EXISTS trigger_sync_event_roster_on_group_assignment ON public.assignments;
DROP TRIGGER IF EXISTS trigger_strip_removed_from_event_target ON public.events;
DROP TRIGGER IF EXISTS trigger_remove_member_from_upcoming_events ON public.members;
DROP TRIGGER IF EXISTS trigger_remove_group_from_upcoming_events ON public.groups;
DROP FUNCTION IF EXISTS public.sync_event_roster_on_group_assignment();
DROP FUNCTION IF EXISTS public.strip_removed_from_event_target();
DROP FUNCTION IF EXISTS public.remove_member_from_upcoming_events();
DROP FUNCTION IF EXISTS public.remove_group_from_upcoming_events();
-- The replaced validate_event_event_type_id() can stay: its bypass is never set once the above are gone.
```

Verification query for Joseph after applying (the SQL Editor may hide NOTICE output):
```sql
select tgname, tgenabled from pg_trigger
where tgname in ('trigger_sync_event_roster_on_group_assignment', 'trigger_strip_removed_from_event_target',
                 'trigger_remove_member_from_upcoming_events', 'trigger_remove_group_from_upcoming_events')
order by 1;   -- expect 4 rows, tgenabled = 'O'

select f, has_function_privilege('anon', f, 'EXECUTE') as anon_can_run,
          has_function_privilege('authenticated', f, 'EXECUTE') as authenticated_can_run
from unnest(array['public.sync_event_roster_on_group_assignment()', 'public.strip_removed_from_event_target()',
                  'public.remove_member_from_upcoming_events()', 'public.remove_group_from_upcoming_events()']) f;   -- expect all false
```

## One-time cleanup of members removed earlier (proposed, NOT run)

Count first (read-only, works before or after the migration):
```sql
-- A. roster rows for removed members on upcoming events
select t.name as community, count(*) as roster_rows,
       count(distinct ea.member_id) as removed_members, count(distinct ea.event_id) as events
from event_attendees ea
join events e on e.id = ea.event_id and e.tenant_id = ea.tenant_id
join members m on m.id = ea.member_id and m.tenant_id = ea.tenant_id
join tenants t on t.id = ea.tenant_id
where m.deleted_at is not null and e.status in ('DRAFT', 'SCHEDULED') and e.start_datetime > now()
group by t.id, t.name;

-- B. removed members still named in upcoming targets
select t.name as community, count(*) as named_entries,
       count(distinct m.id) as removed_members, count(distinct e.id) as events
from events e
join members m on m.tenant_id = e.tenant_id and e.target->'member_ids' @> jsonb_build_array(m.id::text)
join tenants t on t.id = e.tenant_id
where m.deleted_at is not null and e.status in ('DRAFT', 'SCHEDULED') and e.start_datetime > now()
group by t.id, t.name;
```

Cleanup. Run only after the migration is applied (it relies on the target guard). Safe to repeat. Removed rows are not recoverable, so save the output of A and B first. No audit entry is written. The same events also lose any deleted group still in their target.
```sql
begin;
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
-- re-run queries A and B here: both should return no rows
commit;
```

## Branch Name
feature/FP-315-roster-sync-on-group-membership

## Commit Message
FP-315: keep event roster in step with group join and leave

## Pull Request Description
Plain GitHub markdown, no widgets. Include:
- **What changed:** triggers keeping `event_attendees` and `events.target` in step with group membership, member removal and group deletion for upcoming events. Maps to each acceptance criterion of FP-315: (1) join adds to the right events only, (2) leave removes unless covered another way, (3) DRAFT/CANCELLED/started/ended/other-tenant/LEADER untouched, (4) idempotent, (5) RSVPs and attendance untouched, (6) `remove_member()` takes the member off upcoming rosters, (7) migration idempotent and tested locally, verification query given, (8) no audit or log change.
- **Deviations from the DIP**, with reasons (credit any DIP claim you found wrong).
- **Not tested:** the hosted databases, concurrent publish while someone joins (a publish and a join racing in separate transactions could in theory miss one person; the existing FP-156 resync has the same property), device behavior.
- **Manual steps for Joseph (after he applies the migration):** in the Riverside test community: (1) note an upcoming SCHEDULED event that targets Everyone; (2) invite a throwaway address and accept; the new member must appear in that event's invited list and in the phone's event list after a refresh; (3) add the throwaway to a normal group that an upcoming event targets: the event appears; remove them from that group: it disappears; (4) remove the throwaway member: they no longer appear on upcoming events. Events already started or finished must not change.

## Jira Linkage
- PDEEpicID: FP-11
- PDEStoryID: FP-315

## Stop Point
Save this DIP verbatim to documentation/dips/DIP-FP-315.md and do not append executor notes, observations, or any other content to that file after the initial save. Executor observations belong exclusively in the PR description. Branch off current dev and open the PR with gh pr create --base dev; quote the base in your report and do NOT stack it on any other branch. Do not apply any migration to a remote database and do not merge: Joseph applies migrations after review, tests, and merges manually.

Include full diffs for every file in your completion report per Section 5, rule 13, not a summary.
