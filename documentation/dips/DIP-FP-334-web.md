# DIP — FP-334 (Web): Leader or Admin records attendance for a member who cannot self-report

THIS IS A NEW DIP. It is the first and only version of this DIP.

### Not covered — deliberately excluded
- The mobile half: the Leader's screen, the member's "recorded by your leader" text, and any change to phone reminders or badge counts. It is a separate DIP, sent only after this one is merged and deployed.
- Any change to admin_override_attendance, resolve_leader_confirmation or submit_self_report_no. Their audit payloads include leader_note text; that is a separate follow-up ticket. Do not fix it here.
- A "needs help" flag on members (Joseph decided: no flag).
- Correcting an attendance row that already exists: stays with Admin override.
- Changing the grace period itself, or its Admin > Community setting.
- Announcement-type events (they use acknowledgements, not attendance).
- Any change to Talk/formation rules beyond calling the existing sync function.

### Story Summary
Some members (for example elderly members) cannot self-report. Joseph's decisions (2026-12-29, Jira FP-334 comments 10850, 10854, 10855):
- A Leader may record attendance for their assigned members. An Admin-tier user may record for any member.
- The result is the official attendance row itself, written directly with a new confirmation type `leader_on_behalf`, without a self-report. This is a recorded, dated supersession of Invariant rule 1. The self-report table is not touched. Formation credit still comes only from official ATTENDED.
- One message in both directions. If attendance was already recorded on the member's behalf, a later self-report by the member is refused. If the member already self-reported, a Leader or Admin who tries to record for them is refused. Both give exactly this message: "Attendance for this event has already been recorded."
- Records leave the phones when the reporting window has ended or attendance has been recorded (by the member, by a Leader, or by an Admin).
- A read-only list endpoint lets the phone show a Leader only the members who can still be recorded.

### Repo Target
Web (owgc-tech/flockpulse-web): migration, two API routes (one POST, one GET), services, and small changes to self-report and reports code. The mobile app depends on this being merged and deployed first.

### Grounding Check
Read by Atlas on web origin/dev 932aad5. Re-verify every item first. If one does not match, stop and report.

Attendance table and functions:
- Table `attendance` (migration 20260629000008): `attendance_status` IN ('ATTENDED','DID_NOT_ATTEND'); `self_report_id` nullable; `confirmed_by` FK members; `confirmation_type` TEXT NOT NULL with an inline CHECK IN ('leader_confirm','leader_reject','no_self_report_auto','admin_override'); `leader_note` TEXT; `version`. Unique index (tenant_id, event_id, member_id). Migration 20260629000010 adds `attendance_non_auto_requires_confirmer_check` (confirmed_by NOT NULL unless no_self_report_auto) and extends `validate_attendance_tenant_scope`. No later migration was found that changes the confirmation_type CHECK. The inline CHECK's constraint name is NOT verified: look it up in pg_constraint, do not guess it.
- `admin_override_attendance(...)` current body: migration 20260707000026 section 6. It upserts, writes audit via `write_audit_log(tenant,'attendance',id,'admin_override',actor,before,to_jsonb(row))` (the whole row, including leader_note), then calls `sync_talk_completion_for_attendance(tenant,event,member,status,confirmed_at)`. Copy its structure, NOT its audit payload.
- `resolve_leader_confirmation` (20260707000026 section 5) and `submit_self_report_no` (20260629000008 section 4, extended in 20260629000017) INSERT into attendance with no ON CONFLICT. They would fail with a raw unique violation if an attendance row already exists.

Grace period (verified):
- `get_event_effective_status(event_id)` (migration 20260629000009): DRAFT/CANCELLED pass through; before start = SCHEDULED; before end = ACTIVE; before `end_datetime + tenants.attendance_window_hours` hours = COMPLETED; after that = LOCKED.
- `tenants.attendance_window_hours` INTEGER NOT NULL DEFAULT 24, CHECK between 1 and 720 (migration 20260629000005, idempotent copy in 20260629000006). Edited by an Admin on web at Admin > Community (`app/admin/(shell)/community/CommunitySettingsForm.tsx`, saved through `src/features/tenant/service.ts`).
- `block_actions_on_cancelled_or_locked(event_id)` is the existing guard (rewritten in 20260629000009).

Services and patterns:
- `src/features/attendance-overrides/attendance-override.service.ts` and its repository (`isExpectedAttendee`, `getEventExistsForTenant`). Steps: event in tenant, expected attendee via `event_attendees`, the guard, then the RPC.
- `src/features/confirmations/confirmation.service.ts`, `memberScope.ts` (`memberScopeFor(role)` returns 'ASSIGNED_ONLY' or 'ALL'; rank-based and fail-closed) and `confirmation.repository.ts` (`getAssignedMemberIds` reads `assignments` with assignment_type = 'LEADER', leader_member_id = caller, deleted_at IS NULL; `getPendingConfirmations` already drops events whose effective status is LOCKED or CANCELLED via `get_events_effective_statuses`). Route pattern: app/api/confirmations/[selfReportId]/route.ts uses `requireRole('LEADER')` (rank-based: Admin tier passes).
- Self-report: `self-report.service.ts` requires effective status 'COMPLETED' (else SELF_REPORT_NOT_OPEN) via `getEventEffectiveStatus`; blocks duplicates with SELF_REPORT_ALREADY_SUBMITTED (it only looks at member_attendance_reports). `getPendingSelfReports` in self-report.repository.ts lists events with effective status COMPLETED (announcement-type events handled separately via `event_types.system_key = 'ANNOUNCEMENT'`) that the member has no self-report for. It never looks at attendance.
- Consumers of `confirmation_type` (grep over src, app, scripts): `src/features/reports/absenceReasons.ts` (resolveAbsenceReason switch; no case for a new type), `src/features/reports/report.repository.ts` (~line 906, reads confirmation_type and leader_note into resolveAbsenceReason), `app/admin/(shell)/audit-logs/AuditLogBrowser.tsx` line 33 (ACTION_OPTIONS). Existing scripts that mention the old types: test-fp329-csv-reasons.ts, test-fp236-audit-redaction.ts, test-fp322-absence-card.ts, test-fp79-fp80-fp81-fp77-fp78-formation-completion.ts, test-fp257-anonymous-feedback.ts.

Invariants to respect: rule 1 (RSVP and self-report stay separate from official attendance; only a Leader/Admin action produces ATTENDED), rule 2 (no table or route named /attendance/self-report; no fields self_reported_status or leader_confirmed_status), rule 3 (tenant from the token; API-only data access, RLS is not the gate), rule 4 (Talk completion only from official ATTENDED), rule 5 (audit holds member ids, no names or personal text).

NOT verified (check first and report):
- the exact `members` column that marks removed members (expected deleted_at IS NULL) and whether removed members still have event_attendees rows;
- the exact canonical codes in Engineering Spec section 6 (project doc owgc_engineeringspec_v3.md). The codes below are the ones already used in this codebase;
- that 20261229000097 is the next free migration number;
- any existing maximum length for a self-report reason or leader_note. If none exists, use 1000 characters for the new `reason`.

### Implementation Plan
1. Bootstrap: save this DIP verbatim to documentation/dips/DIP-FP-334-web.md FIRST. Then create the branch off current dev.

2. Migration `supabase/migrations/20261229000097_leader_on_behalf_attendance.sql` (idempotent; written to disk, validated locally with `supabase db reset`; NEVER applied to a remote database by you):
   a. Replace the inline CHECK on attendance.confirmation_type so it also allows 'leader_on_behalf'. Look up the real constraint name in pg_constraint. DROP CONSTRAINT IF EXISTS, then ADD. Running twice must be safe.
   b. Function `public.record_attendance_on_behalf(p_tenant_id uuid, p_event_id uuid, p_member_id uuid, p_attendance_status text, p_actor_member_id uuid, p_reason text)` returning (attendance_id uuid, version int, confirmed_at timestamptz). SECURITY DEFINER, SET search_path = public, pg_catalog. In one transaction:
      - take `pg_advisory_xact_lock` keyed on (event_id, member_id);
      - refuse if the actor is the member ('FORBIDDEN_SCOPE');
      - refuse if the member is not an expected attendee (event_attendees) or is removed ('FORBIDDEN_SCOPE');
      - refuse if a member_attendance_reports row OR an attendance row already exists for (tenant, event, member), with the exact message "Attendance for this event has already been recorded." (code 'CONFIRMATION_NOT_ALLOWED');
      - refuse if the status is DID_NOT_ATTEND and the reason is blank ('VALIDATION_ERROR');
      - INSERT into attendance with self_report_id NULL, confirmed_by = actor, confirmation_type = 'leader_on_behalf', leader_note = trimmed reason (NULL when none given and status is ATTENDED), version 1;
      - write_audit_log(tenant, 'attendance', id, 'leader_on_behalf', actor, NULL, jsonb_build_object('id', id, 'event_id', event_id, 'member_id', member_id, 'attendance_status', status, 'confirmation_type', 'leader_on_behalf')). NEVER put leader_note, the reason or any name in the audit payload;
      - PERFORM sync_talk_completion_for_attendance(tenant, event, member, status, confirmed_at);
      - RETURN the row.
      REVOKE ALL on the function from PUBLIC, anon and authenticated. GRANT EXECUTE to service_role only.
   c. Close the race and the clash with self-report: a BEFORE INSERT trigger on member_attendance_reports that takes the same advisory lock and raises 'ATTENDANCE_ALREADY_RECORDED' when an attendance row already exists for (tenant, event, member). Trigger functions need no EXECUTE grant at fire time. Prove that the unique violation can no longer happen in resolve_leader_confirmation and submit_self_report_no. Check that the existing "No" self-report flow (report insert first, then attendance insert inside submit_self_report_no) still works.

3. Service `src/features/attendance-on-behalf/attendance-on-behalf.service.ts`, with repository, types and a pure helper file (no imports) for body validation and the scope decision. Steps for recording:
   - validate the body, else VALIDATION_ERROR;
   - event exists in the tenant, else NOT_FOUND;
   - scope: if memberScopeFor(role) === 'ASSIGNED_ONLY', the member must be in getAssignedMemberIds(tenant, callerId), else FORBIDDEN_SCOPE. Admin tier is unrestricted. A caller can never record themselves (FORBIDDEN_SCOPE);
   - the member must be an expected attendee, else FORBIDDEN_SCOPE;
   - block_actions_on_cancelled_or_locked: if blocked, ATTENDANCE_NOT_OPEN;
   - effective status must be 'COMPLETED' (same helper as self-report); before the event has ended, SELF_REPORT_NOT_OPEN;
   - then the RPC. Map DB errors to the codes above. Anything unexpected is rethrown and never shown raw.

4. Route `app/api/attendance/on-behalf/route.ts`, POST: `requireRole('LEADER')` (rank-based). Body { event_id, member_id, attendance_status: 'ATTENDED' | 'DID_NOT_ATTEND', reason? }. Tenant and actor come from the token only. Success: 200 with the standard envelope { data: { attendance_id, version, confirmed_at } } (never an empty body). Errors: VALIDATION_ERROR 400, NOT_FOUND 404, FORBIDDEN_SCOPE 403, ATTENDANCE_NOT_OPEN 422, SELF_REPORT_NOT_OPEN 422, CONFIRMATION_NOT_ALLOWED 422. The CONFIRMATION_NOT_ALLOWED message for "already recorded" is exactly: Attendance for this event has already been recorded.

5. List endpoint `GET /api/attendance/on-behalf/pending`, in the same route folder structure (for example app/api/attendance/on-behalf/pending/route.ts). Read-only. `requireRole('LEADER')`. Returns { data: rows } where each row is: event_id, event_name, event_start_datetime, event_end_datetime, event_location_name, member_id, member_first_name, member_last_name. A row exists only when ALL of these are true:
   - the event effective status is COMPLETED (so not yet ended = no, window closed/LOCKED = no, CANCELLED = no, announcement-type event = no);
   - the member is an expected attendee of the event, not removed, and is not the caller;
   - the member has NO member_attendance_reports row and NO attendance row for that event;
   - for a Leader (memberScopeFor 'ASSIGNED_ONLY'): the member is in getAssignedMemberIds. Admin tier sees every such member.
   Order: event end newest first, then last name, first name. Use batched queries (event_attendees, effective statuses with `get_events_effective_statuses`, reports, attendance, members), not one query per row. If the Leader has no assigned members, return an empty list without querying further. State the upper bound on size in the PR (the window is at most 720 hours).

6. Self-report side (`self-report.service.ts` and `self-report.repository.ts`):
   - before accepting a report (Yes or No), if an attendance row already exists for (tenant, event, member), refuse with code SELF_REPORT_ALREADY_SUBMITTED and the exact message "Attendance for this event has already been recorded.";
   - map the trigger's ATTENDANCE_ALREADY_RECORDED to the same code and message;
   - `getPendingSelfReports` must also exclude events for which the member already has an attendance row, so the event leaves the member's "to report" list once a Leader or Admin has recorded it;
   - do not change anything else in that function (announcements stay as they are). In the PR, say how the phone handles SELF_REPORT_ALREADY_SUBMITTED today. If you think another canonical code fits better, explain it in the PR and use the canonical one.

7. Reports: in `src/features/reports/absenceReasons.ts` add a case for 'leader_on_behalf': the leader_note becomes the reason with source 'leader' (null when blank), like leader_reject. Change nothing else there.

8. `app/admin/(shell)/audit-logs/AuditLogBrowser.tsx`: add 'leader_on_behalf' to ACTION_OPTIONS. Nothing else in that file.

9. Tests: standalone tsx scripts like the existing ones, `scripts/test-fp334-on-behalf.ts` (the folder is gitignored: force-add it). Cover:
   - pure helper: body validation and the scope decision for each role (LEADER, PASTORAL_LEADER, MEMBER, and all four Admin-tier roles);
   - absenceReasons new case;
   - SQL checks against the local Supabase stack: happy path for ATTENDED and DID_NOT_ATTEND; blank reason refused; actor equals member refused; not an expected attendee; removed member; existing self-report refused with the exact message; existing attendance refused with the exact message; apply the migration twice; a Talk-linked event gives a talk_completions row only for ATTENDED and none for DID_NOT_ATTEND; the audit entry has no leader_note and no name; another tenant's event or member refused; privileges (anon and authenticated cannot execute, service_role can);
   - after a Leader record, the member's self-report (Yes and No) is refused with the exact message; the older confirm and "No" paths still work for other members;
   - grace period boundary: set a test tenant's attendance_window_hours to a small value (for example 1) and show that recording works just before end + window, and is refused with ATTENDANCE_NOT_OPEN just after it; before the event ends it is refused with SELF_REPORT_NOT_OPEN;
   - the pending list: shows a COMPLETED event's assigned members with nothing recorded; hides a member after a Leader record, after a self-report (Yes and No), when the event is LOCKED or CANCELLED, for an announcement-type event, for a removed member, and for the caller; a Leader sees only assigned members while Admin tier sees all; the query count does not grow with the number of rows;
   - `getPendingSelfReports`: the member's list no longer shows an event once attendance is recorded.
   Run tsc and every existing script under scripts/ that does not need a device or the hosted database, and report the counts.

10. Do not touch admin_override_attendance, resolve_leader_confirmation, submit_self_report_no or any other function. No other files.

### Files to Create/Modify
Create:
- supabase/migrations/20261229000097_leader_on_behalf_attendance.sql
- src/features/attendance-on-behalf/ (service, repository, types, pure helper)
- app/api/attendance/on-behalf/route.ts
- app/api/attendance/on-behalf/pending/route.ts
- scripts/test-fp334-on-behalf.ts
- documentation/dips/DIP-FP-334-web.md
Modify:
- src/features/self-reports/self-report.service.ts
- src/features/self-reports/self-report.repository.ts
- src/features/reports/absenceReasons.ts
- app/admin/(shell)/audit-logs/AuditLogBrowser.tsx
Must stay untouched (show `git diff origin/dev HEAD -- <file>` with zero output): app/api/attendance/override/**, src/features/attendance-overrides/**, src/features/confirmations/**, src/features/tenant/**, every existing migration, package.json, package-lock.json.

### Migration Files
Described in the Implementation Plan, step 2. Written to disk and validated locally with the Supabase CLI. You must NOT apply it to any remote database. Order for Joseph: apply the migration to fpdb-dev BEFORE merging (the new code calls the new function and the new trigger). It is additive, so older code ignores it. Include in the PR a verification query that shows the function exists, the trigger exists, and the CHECK allows 'leader_on_behalf'. The SQL Editor may not show RAISE NOTICE output.

### Branch Name
feature/FP-334-leader-records-attendance-web

### Commit Message
FP-334: Leader or Admin records attendance for a member (web)

### Pull Request Description
Plain GitHub markdown. Map behaviour to each acceptance criterion:
- A Leader can record only for assigned members; any other member gives FORBIDDEN_SCOPE. Admin tier can record for anyone.
- Tenant comes from the token; no cross-tenant writes.
- Cancelled or locked events give ATTENDANCE_NOT_OPEN; events not yet ended give SELF_REPORT_NOT_OPEN.
- ATTENDED gives formation credit through the official row only; DID_NOT_ATTEND removes only a completion that this event produced.
- Audit holds ids and status only, no reason text.
- Both directions give exactly: "Attendance for this event has already been recorded."
- The pending list shows only members who can still be recorded, and rows leave it when recorded, reported, or when the window ends.
- Every attendance report still adds up (list what you checked).
List deviations from this DIP with reasons. State exactly what was NOT tested (hosted database, the routes over HTTP, concurrency beyond what you simulated, any phone behaviour). Include the verification query and the manual steps for Joseph.

### Jira Linkage
- PDEEpicID: use the epic shown on FP-334 (Atlas did not verify it).
- PDEStoryID: FP-334

### Stop Point
Save this DIP verbatim to documentation/dips/DIP-FP-334-web.md as your FIRST action, before any code, and do not append executor notes or anything else to that file afterwards. Executor observations go only in the PR description. Branch off current dev; open the PR with `gh pr create --base dev`; quote the base in your report. Do NOT stack on any other branch. Do not apply any migration to a remote database. Do not merge: Joseph applies the migration after review, then tests and merges. The shared folder rule applies: Joseph will not run git or deploy scripts in the web folder until you report.
Include full git diffs for every file in your completion report (nothing elided), and for files that must stay untouched show `git diff origin/dev HEAD -- <file>` with zero output.
