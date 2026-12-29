# DIP — FP-323 (Web): Attendance reports — members who never self-reported by lock count as absent

### Not covered — deliberately excluded
- FP-322 (the absence card). Joseph will get a re-issued FP-322 DIP AFTER this one is merged. Do not start it.
- Members who said "Yes" and were never confirmed by their leader. They stay OUT of the numbers (FP-324 decides what to do later).
- Saving anything. No attendance rows are created, no migration, no audit entries. The rule is applied when the report runs.
- The Attendance detail report (reads attendance directly, ~line 293 of report.repository.ts) and the dashboard stats (~line 1010). Do not change them; only REPORT in the PR whether they now disagree with the percentage report and how.
- Mobile, formation credit (only ATTENDED counts there, unchanged), notifications, and the lock job.

### Story Summary
Today a member who was expected at an event and never self-reported is counted as neither present nor absent, so attendance percentages are too high. A code comment above getEligibleAttendanceRows says unreported slots are turned into DID_NOT_ATTEND at lock; Atlas verified that no code does this (the lock is only a time rule). Joseph decided (2026-12-29): such a member counts as absent, derived when the report runs, nothing saved. The percentage report and the yearly matrix both read their rows from getEligibleAttendanceRows, so the rule goes there once and both agree. Later, the FP-322 card will show the reason "Did not self-report, therefore no reason".

### Repo Target
Web (Next.js), owgc-tech/flockpulse-web. dev is at 4cf4d9c (FP-321 merged). No mobile, no migration.

### Grounding Check
Read by Atlas on 2026-12-29 from dev at 4cf4d9c. RE-VERIFY every line first. If a claim is wrong, STOP and report before coding.
- src/features/reports/report.repository.ts, getEligibleAttendanceRows (~lines 376-455, not exported, two callers: getAttendanceMatrixByEventType ~line 496 and getAttendancePercentage ~line 599):
  - it selects the tenant's events (type and date filters), asks the RPC get_events_effective_statuses and keeps COMPLETED and LOCKED events (the status text is read but only the id is kept);
  - it reads event_attendees (the expected slots), then attendance rows, and returns one row per slot with attendance_status 'ATTENDED' | 'DID_NOT_ATTEND' | null (null = no attendance row yet);
  - both callers skip null rows (matrix: `if (row.attendance_status === null) continue;`; percentage: `resolvedRows = eligibleRows.filter(r => r.attendance_status !== null)`), and count anything else as present or absent. So returning DID_NOT_ATTEND for a derived slot is enough for both to count it as absent; do NOT edit the callers.
- LOCKED is derived by time, not stored by a job: get_event_effective_status (migration 20260629000009) returns LOCKED when now() >= end_datetime + tenants.attendance_window_hours (default 24, CHECK 1-720); DRAFT and CANCELLED keep their stored status. The pg_cron job in 20260629000005 only sets events.status = 'LOCKED'; it writes no attendance rows.
- The only writers of `attendance` rows are: submit "No" (no_self_report_auto), resolve_leader_confirmation (leader_confirm / leader_reject), admin_override_attendance. Nobody writes a row for a member who never reports (verified by grepping every INSERT INTO attendance in supabase/migrations).
- A "Yes" self-report creates member_attendance_reports with confirmation_status PENDING_CONFIRMATION and NO attendance row until a leader acts. After lock, confirm and override are blocked (ATTENDANCE_NOT_OPEN). Such a slot has no attendance row but DOES have a self-report row, and must stay null (excluded).
- member_attendance_reports has unique intent per (tenant_id, event_id, member_id); one row per member per event. members.deleted_at IS NULL means active (listActiveMemberLabels from FP-321 uses it).
- RISK FOUND BY ATOMIC READING: the queries on event_attendees and attendance inside getEligibleAttendanceRows have no .range() or .limit(). Supabase API responses are capped (default 1000 rows; Claude Code must verify the project's setting from supabase/config.toml, and treat 1000 as the cap if unsure). Today a truncated attendance read silently turns real rows into "pending" (excluded). After this change it would turn real ATTENDED rows into derived ABSENCES. So this DIP must page every read it depends on (see Implementation Plan 2). FP-321's listActiveMemberLabels shows the paging style used in this repo (.order('id').range(from, from + PAGE - 1) in a loop).
- Invariants: official attendance stays the sole source; the derived absence is computed, never written; it does not touch RSVP; no ATTENDED is ever derived (only Leader/Admin confirmation makes ATTENDED); tenant id from the JWT as today; Leader scope (memberIdFilter) is unchanged and the derivation runs only on the slots already returned for that scope.
- Atlas has NOT verified: what happens to event_attendees slots when a member is removed (remove_member, FP-235/237). Check migration 20261004000079 and report in the PR. This DIP derives absences only for ACTIVE members (members.deleted_at IS NULL), so a removed member never gains new derived absences.

### Implementation Plan
Phase 0 (in order): save this DIP verbatim to documentation/dips/DIP-FP-323.md, create feature/FP-323-unreported-absent-at-lock off CURRENT dev, re-verify the Grounding Check, then code. Do not stack.

1. Pure helper: new src/features/reports/derivedAbsence.ts (no imports, client-safe).
   - deriveSlotAttendance({ recorded: 'ATTENDED' | 'DID_NOT_ATTEND' | null, isLocked: boolean, hasSelfReport: boolean, isActiveMember: boolean }): { status: 'ATTENDED' | 'DID_NOT_ATTEND' | null; derived: boolean }.
     - recorded is not null: that status, derived false (never overridden).
     - recorded null AND isLocked AND no self-report AND active member: DID_NOT_ATTEND, derived true.
     - every other case: null, derived false (COMPLETED-but-open, Yes pending, removed member).
2. Repository: modify ONLY getEligibleAttendanceRows (and its row type, which gains optional `derived_absence?: boolean`).
   - Keep the set of event ids whose effective_status is 'LOCKED'.
   - Page the event_attendees read and the attendance read (and any new read) so no result can be cut at the API row cap; keep the same filters.
   - Only when at least one slot is on a LOCKED event with no attendance row: read member_attendance_reports (tenant_id, event_id in the locked ids, member_id in the affected ids; paged) for (event_id, member_id) pairs, and read members (id, deleted_at; tenant_id; paged) for the affected member ids. Chunk .in() lists at 200 ids.
   - Build each returned row with deriveSlotAttendance; set derived_absence true on derived rows.
   - Replace the wrong comment above the function (the one saying unreported slots are resolved at lock by no_self_report_auto) with a correct one: unreported slots on LOCKED events are DERIVED as DID_NOT_ATTEND here (FP-323); COMPLETED slots without an attendance row stay pending; "Yes" without confirmation stays pending.
   - Do NOT change getAttendancePercentage, getAttendanceMatrixByEventType, roundToOneDecimal or any other function.
3. Tests: new scripts/test-fp323-unreported-absent.ts (standalone tsx; scripts/ is gitignored so force-add it; follow assertLocalDb as in scripts/test-fp321-attendance-threshold.ts).
   - Pure: every row of the table in step 1, plus "never overrides a recorded ATTENDED".
   - If the local Supabase stack is available, DB-backed with planted data: a LOCKED event (end_datetime older than the tenant window) and a COMPLETED-but-open event, a CANCELLED event; members who (a) have an ATTENDED row, (b) self-reported No, (c) self-reported Yes and are pending, (d) never reported, (e) never reported but removed, (f) never reported on an event of ANOTHER tenant. Expected: only (d) on the LOCKED event becomes absent; (c) and (e) and the COMPLETED-open and CANCELLED events add nothing; getAttendancePercentage and getAttendanceMatrixByEventType both show the same absent counts; a Leader scope that excludes (d) does not change; and a before/after check that percentages for members without unreported slots are identical. Plus a paging test with more than 1,000 slots (for example 40 members x 30 locked events) where every member has an attendance row: no derived absences may appear and the counts must be exact.
   - If the local stack is not available, say so plainly under "not tested".

### Files to Create/Modify
Create: src/features/reports/derivedAbsence.ts, scripts/test-fp323-unreported-absent.ts, documentation/dips/DIP-FP-323.md
Modify: src/features/reports/report.repository.ts (getEligibleAttendanceRows, its row type and its comment only)
Must stay untouched (show `git diff dev <branch> -- <file>` with zero output): report.service.ts, the bodies of getAttendancePercentage and getAttendanceMatrixByEventType, listActiveMemberLabels, every route, every component under app/, attendanceThreshold.ts, the export and audit files, anything under supabase/.

### Migration Files (if applicable)
None.

### Branch Name
feature/FP-323-unreported-absent-at-lock

### Commit Message
FP-323: count members who never self-reported by lock as absent in attendance reports

### Pull Request Description
Plain GitHub markdown, no widgets. Map behavior to each acceptance criterion in Jira FP-323 (fetch the ticket and read it): unreported slots on LOCKED events count as absent in the percentage report and the yearly matrix; COMPLETED-open events, Yes-pending slots and removed members are still excluded; Leader scope unchanged; no writes, no audit, no migration; wrong comment corrected. Put this warning at the top: "Existing percentages will go DOWN after this merges, because past no-shows now count." State the paging fix and why it is needed (row cap). Report: what remove_member does to event_attendees; whether the Attendance detail report and dashboard stats now disagree with the percentage report; the Supabase row cap you found. List deviations from this DIP with the reason. State exactly what was NOT tested (browser, hosted database, local database if not run). Manual steps for Joseph (dev preview, as Admin):
1. Before merging, run the read-only preview query Atlas gives you in Supabase SQL Editor on dev and note the number (how many slots would become absences).
2. After the preview deploys: Reports > Attendance % by Date Range, a range that includes locked events, Member view. Note a member you know never self-reported: the Absent number should now include those events.
3. Compare with before (a screenshot taken before merging helps): percentages should be the same or lower, never higher.
4. A recent event still inside its attendance window: its members who have not reported should NOT be counted yet.
5. Yearly matrix (Attendance > Yearly matrix view): the same direction of change; no member's figure goes up.

### Jira Linkage
- PDEEpicID: FP-36
- PDEStoryID: FP-323

### Stop Point
Save this DIP verbatim to documentation/dips/DIP-FP-323.md and do not append executor notes, observations, or any other content to that file after the initial save. Executor observations belong exclusively in the PR description. Branch off current dev and open the PR with gh pr create --base dev; quote the base in your report and do NOT stack it on any other branch. Do not apply any migration (there is none) and do not merge: Joseph tests and merges manually. tsc and npm run build must pass. Include full diffs for every file in your completion report per Section 5, rule 13, not a summary. Joseph will not run git or deploy scripts in this folder while you work.
