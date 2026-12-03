# DIP — FP-291, FP-292 (Web): Leader scope fix + same-tenant member check on assignments

## Not covered — deliberately excluded
- FP-293 (GET /api/members and group-members exposure of emails), FP-294 (Medium/Low items), FP-243 (JSONB assignee tenant check): separate jobs.
- Rejecting INACTIVE/removed members when creating an assignment: not changed here (behavior stays as today; only same-tenant is added).
- Mobile: no change. No mobile code calls a new field or endpoint.
- The one soft-deleted cross-tenant test row on fpdb-dev (assignment id fdc8de41-f890-42f0-811e-2365b00a7653): leave it exactly as is. Do not edit or delete data.

## Story Summary
Two High findings from the FP-174 internal review (documentation/security/FP-174-internal-review-2026-12.md, findings F-01 and F-03).
FP-291 (F-01): confirmation.service.ts scopes a leader to assigned members only when role is literally 'LEADER'. A PASTORAL_LEADER (same rank) skips the filter, sees all pending confirmations tenant-wide, and can confirm anyone's attendance.
FP-292 (F-03): POST /api/assignments (Admin only) takes memberId from the request body and never checks it belongs to the caller's tenant; the trigger validate_assignment_tenant() checks group_id and leader_member_id but not member_id. Confirmed live on dev 2026-12-02: a Riverside Admin attached another community's member to a Riverside group (201) and then read that person's name and email through GET /api/groups/:id/members.
They share one DIP because both are small, in the same release, and FP-292 needs a migration replacing validate_assignment_tenant(), which no other open DIP touches.

## Repo Target
Web (Next.js) only: owgc-tech/flockpulse-web.

## Grounding Check
VERIFIED by Atlas this session (dev commit 28ebb62). Re-verify each before editing; if any is wrong, say so in the PR and use the correct fact.
- src/features/confirmations/confirmation.service.ts: line 39 (listPendingConfirmations) and line 69 (submitConfirmation) both use `if (callerRole === 'LEADER')`. Those are the only two literal role checks of this kind in src/ and app/ (a grep for === 'LEADER' / 'PASTORAL_LEADER' found no others that gate scope).
- app/api/confirmations/pending/route.ts line 8 and app/api/confirmations/[selfReportId]/route.ts line 13 use requireRole('LEADER'), so MEMBER cannot reach the service; LEADER, PASTORAL_LEADER and Admin-tier roles can.
- src/lib/auth/middleware.ts: exports isExactlyLeaderTier(role), isAdminTier(role), isLeaderTierOrAbove(role), rank-based on ROLE_HIERARCHY (ADMIN/SR_COORDINATOR/COORDINATOR/COMMUNITY_SERVANT = 3; LEADER/PASTORAL_LEADER = 2; MEMBER = 1).
- src/features/assignments/service.ts: createGroupAssignment (line 34) and createLeaderAssignment (line 57) insert { tenant_id: ctx tenant, member_id: <body memberId>, ... } with no check that the member (or leaderMemberId) is in the tenant. Route: app/api/assignments/route.ts POST, requireRole('ADMIN'); it reads memberId, assignmentType, groupId, leaderMemberId from the body.
- supabase/migrations/20261004000079_removed_members_leave_no_live_links.sql lines ~51-80: current definition of validate_assignment_tenant() (SECURITY DEFINER, search_path 'public','pg_catalog'): checks groups.id/tenant for group_id, and members.id/tenant/(deleted_at rule) for leader_member_id. It does NOT check NEW.member_id. The trigger trigger_validate_assignment_tenant is BEFORE INSERT OR UPDATE on assignments (migration 20260712000035). assignments.member_id is NOT NULL.
- Data (read-only, 2026-12-02): fpdb-prod has 126 assignment rows, 0 whose member is in another tenant. fpdb-dev has 129 rows, 1 such row (the soft-deleted test row above), 0 active.
- GET /api/groups/:id/members (app/api/groups/[id]/members/route.ts) is open to all roles and returns email; that exposure is FP-293, not this DIP.
- Latest migration on disk: 20261130000093_agreement_acceptance.sql, so the next is 94. Re-check `ls supabase/migrations | tail`.
- Error codes: use canonical codes from Engineering Spec section 6. Plan: NOT_FOUND (404) when a member, leader or group is not in the caller's tenant (same answer as "does not exist", so nothing leaks about other tenants). Check section 6 and the codes already used in app/api/assignments/route.ts before using it. If you disagree, stop and say why in the PR.
- Domain rules: no change to RSVP, self-report, official attendance or formation. Tenant id still derived from the JWT only. Cross-tenant referential safety rule (Section 5.4) is being completed, not relaxed. API-only data access: no new table, no grants changed.

## Implementation Plan
Bootstrap first: before any code, save this DIP verbatim to documentation/dips/DIP-FP-291-FP-292.md. Never append to it afterwards.
Then create branch feature/FP-291-FP-292-leader-scope-and-assignment-tenant from CURRENT dev (git fetch first; quote the dev commit you branched from).

FP-291:
1. In confirmation.service.ts replace both `callerRole === 'LEADER'` checks with a rank-based, fail-closed check: scope to assigned members for anything that is NOT Admin-tier, i.e. `if (!isAdminTier(callerRole))`. (Reason: any future role added below Admin must never silently get tenant-wide access.) Import isAdminTier from '@/src/lib/auth/middleware'. Keep the comments accurate (mention PASTORAL_LEADER).
2. Read callResolveLeaderConfirmation in confirmation.repository.ts and the SQL function resolve_leader_confirmation (find its latest migration): report in the PR whether the SQL function also enforces the leader-scope, and whether anything else reachable from these two routes decides scope by literal role string. Do not change SQL for this; if you find a gap, list it in the PR as a proposed follow-up.
3. Put the decision in a small pure helper (for example `memberScopeFor(role)` returning 'ASSIGNED_ONLY' | 'ALL') so it can be tested without a database.

FP-292 (service):
4. In assignments/service.ts, before the insert in createGroupAssignment, verify memberId is a member of input.tenantId (service client, filter by id and tenant_id); in createLeaderAssignment verify both memberId and leaderMemberId. If not found in the tenant, throw an error mapped by the route to the canonical NOT_FOUND (404) response. Do not add an "is active" requirement (deliberately excluded).
5. Also map the database exception CROSS_TENANT_ACCESS (raised by the trigger, including for group_id) to the same 404 NOT_FOUND instead of a 500, as a second line of defence.
6. Do not change how a member-in-same-tenant, valid-group request behaves (still 201; duplicate still DUPLICATE_ASSIGNMENT 409).
7. Check the other writers of assignments that take ids from a request (app/api/members/[id]/pastoral-leader/route.ts, bulk-reassign-leader, groups bulk-reassign-owner, auto-assign): they will now be covered by the trigger. List each one in the PR with what happens for a cross-tenant id (error code returned to the caller). If one returns a raw 500 for CROSS_TENANT_ACCESS, map it to the canonical code in the same way, in this PR, only if it is a few lines; otherwise list it as a follow-up.

## Files to Create/Modify
- documentation/dips/DIP-FP-291-FP-292.md (verbatim DIP, frozen)
- src/features/confirmations/confirmation.service.ts (modify)
- src/features/assignments/service.ts (modify)
- app/api/assignments/route.ts (modify only if needed to return the mapped 404)
- a new pure helper file for the scope decision under src/features/confirmations/ (name it yourself; keep it tiny)
- supabase/migrations/20261202000094_assignments_member_same_tenant.sql (create)
- scripts/test-fp291-fp292.ts (create; scripts/ is gitignored, so `git add -f`)
- Do NOT touch: any other migration file, middleware.ts, mobile code. Show `git diff dev [branch] -- supabase/migrations/20261004000079_removed_members_leave_no_live_links.sql src/lib/auth/middleware.ts` with zero output.

## Migration Files
Write to disk, validate locally with supabase start + supabase db reset, NEVER apply to any remote project. File: supabase/migrations/20261202000094_assignments_member_same_tenant.sql

The migration must be CREATE OR REPLACE FUNCTION public.validate_assignment_tenant() with EXACTLY the migration-79 definition plus one new block placed first, before the group_id block:

```sql
  -- FP-292: the assigned member must belong to the same tenant as the row.
  -- Applies to every row (including soft-deleted); a bare foreign key only proves the row exists.
  IF NOT EXISTS (
    SELECT 1 FROM members m
    WHERE m.id = NEW.member_id AND m.tenant_id = NEW.tenant_id
  ) THEN
    RAISE EXCEPTION 'CROSS_TENANT_ACCESS: member_id % does not belong to tenant %', NEW.member_id, NEW.tenant_id;
  END IF;
```

Rules for the migration:
- Keep LANGUAGE plpgsql, SECURITY DEFINER, SET search_path TO 'public', 'pg_catalog' exactly as in migration 79. Do not touch the group_id and leader_member_id blocks or their messages. Do not recreate the trigger (it already points at this function by name); do not change grants (CREATE OR REPLACE keeps them; a trigger function needs no EXECUTE at fire time).
- It must be idempotent (safe to run twice) and must not modify or delete any data.
- Add a header comment: purpose (FP-292), that it replaces the migration-79 definition, and that existing rows are not re-validated by a trigger change.
- Prove it programmatically: extract the migration-79 function body and the new body, diff them, and paste the diff in the PR. Only the added block and the header comment may differ.

Order note for Joseph: this migration is purely additive hardening and the new TypeScript does not call it, so either order works; the plan is to apply it to dev, test, then prod, then merge.
For Joseph's verification after applying (include this in the PR): `select position('member_id' in pg_get_functiondef('public.validate_assignment_tenant()'::regprocedure)) > 0 as has_member_check;` should return true.

## Branch Name
feature/FP-291-FP-292-leader-scope-and-assignment-tenant

## Commit Message
FP-291, FP-292: scope leader confirmations by rank and enforce same-tenant member on assignments

## Tests (required)
scripts/test-fp291-fp292.ts (standalone tsx, no network):
- Scope helper matrix: ADMIN, SR_COORDINATOR, COORDINATOR, COMMUNITY_SERVANT -> ALL; LEADER and PASTORAL_LEADER -> ASSIGNED_ONLY; MEMBER -> ASSIGNED_ONLY (fail-closed).
- Mocked service-client tests for createGroupAssignment/createLeaderAssignment: member not in tenant -> NOT_FOUND and no insert call; leader not in tenant -> NOT_FOUND; valid same-tenant -> insert called once; trigger exception CROSS_TENANT_ACCESS -> mapped to NOT_FOUND.
Local database (supabase db reset, then plain SQL as service role), report each result:
- Insert assignment with member from tenant B and tenant_id of tenant A (group in A): refused with CROSS_TENANT_ACCESS.
- Same-tenant insert (GROUP and LEADER): succeeds. Soft-delete of that row: succeeds. Soft-delete of a non-system-group row for a removed member (use the remove_member() flow if available): succeeds.
- The Everyone-group auto-assignment on member creation and the remove_member() flow still work end to end.
- Apply the migration twice: second run succeeds with no changes.
- Run npx tsc --noEmit and the project's existing test scripts that touch assignments or confirmations.
Say plainly in the PR what was not tested: hosted database, concurrency, real devices, and a real PASTORAL_LEADER login.

## Pull Request Description
Plain GitHub markdown. For each FP-291/FP-292 acceptance point, map behavior to the change: (a) PASTORAL_LEADER sees only assigned members' pending confirmations and cannot confirm others (FORBIDDEN_SCOPE); Admin tier unchanged; (b) cross-tenant memberId/leaderMemberId/groupId on POST /api/assignments returns the canonical 404 and writes nothing; (c) the trigger now refuses a row whose member is in another tenant. Include: the dev commit you branched from, the migration-79 vs new diff, the list from step 7, the answer to step 2, deviations from this DIP with reasons, and the manual steps for Joseph: (1) apply migration 94 in the Supabase SQL Editor to fpdb-dev, run the verification query; (2) on dev, repeat the cross-tenant POST from the browser console test (expect 404 and no row); (3) as an Admin, same-tenant assignment from the admin screen still works; (4) apply to fpdb-prod after the dev check; (5) merge into dev; (6) wait for Vercel Ready.

## Jira Linkage
- PDEEpicID: FP-170
- PDEStoryID: FP-291, FP-292

## Stop Point
Save this DIP verbatim to documentation/dips/DIP-FP-291-FP-292.md and do not append executor notes, observations, or any other content to that file after the initial save. Executor observations belong exclusively in the PR description. Branch off current dev and open the PR with gh pr create --base dev; quote the base in your report and do NOT stack it on any other branch. Do not apply any migration to a remote database and do not merge: Joseph applies migrations after review, tests, and merges manually.

Include full diffs for every file in your completion report per Section 5, rule 13, not a summary.
