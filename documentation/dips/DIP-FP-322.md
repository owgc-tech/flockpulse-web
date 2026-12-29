# DIP — FP-322 (Web): Attendance % report — click/hover/tap card on the absence count showing date, event and reason
**This DIP REPLACES the earlier FP-322 DIP draft. If you were given another one, ignore it.**

### Not covered — deliberately excluded
- Putting reasons in the CSV export. The CSV stays counts only (see Decisions). Reasons must never leave the app by accident.
- Group and Community rows. Only Member rows get the card.
- Any change to how the percentage, the absence count, the "no data" list or the derived absences are computed (FP-130, FP-321, FP-323). Unchanged.
- "Yes" self-reports never confirmed by a leader (FP-324), leave and cancelled-event rules (not decided yet).
- Changing who can see the report, the audit log format, mobile, and migrations.

### Story Summary
In the Member view of "Attendance % by Date Range", the Absent number becomes a button. Hover, click, tap or keyboard (Enter/Space) opens a small card listing each missed meeting: the date (community timezone), the event name and the reason, newest first, scrolling if long. The card lists exactly the absences the count is made of, including absences derived by FP-323 for members who never self-reported (reason text: "Did not self-report, therefore no reason"). A recorded absence without a reason says "No reason given". Joseph's decisions (2026-12-28 and 2026-12-29), Jira FP-322.

### Repo Target
Web (Next.js), owgc-tech/flockpulse-web. dev is at 301267d (FP-321 and FP-323 merged). No mobile, no migration.

### Grounding Check
Read by Atlas on 2026-12-29 from dev at 301267d. RE-VERIFY every line first. If a claim is wrong, STOP and report before coding.
- src/features/reports/report.repository.ts, `getEligibleAttendanceRows` (~line 376, NOT exported; filters { eventTypeIds, dateFrom, dateTo, memberIdFilter }). After FP-323 each returned row is { event_id, member_id, start_datetime, attendance_status, derived_absence? }. `derived_absence: true` is set only when DID_NOT_ATTEND was DERIVED (LOCKED event, no attendance row, no self-report, active member); recorded absences have it unset. The percentage report and the yearly matrix read this one function, so the card MUST be built on it too, so it always matches the Absent number. Its reads are paged (API row cap is 1000); any new read in this DIP must be paged the same way (use its pageAll approach or an equivalent .order('id').range(...) loop).
- Where the reason of a RECORDED absence is stored (verified in migrations 20260629000008, 20260629000017, 20260707000026, 20261120000088):
  - Member said "No": `submit_self_report` inserts `member_attendance_reports` with `reason` (required by CHECK `self_reports_reason_required_check`) and an `attendance` row with `confirmation_type = 'no_self_report_auto'`, `self_report_id` set, `leader_note` NULL. Reason = member_attendance_reports.reason.
  - Member said "Yes", leader rejected: `resolve_leader_confirmation` inserts `attendance` with DID_NOT_ATTEND, `confirmation_type = 'leader_reject'`, `leader_note = p_leader_note` (optional; app/api/confirmations/[selfReportId]/route.ts passes `leader_note`). The linked self-report `reason` is NULL (Yes). Reason = attendance.leader_note.
  - Admin override: `admin_override_attendance` writes `leader_note = p_reason`, `confirmation_type = 'admin_override'`; app/api/attendance/override/route.ts returns 400 MISSING_FIELD when reason is empty, so it is always present. `self_report_id` is kept when a self-report existed. Reason = attendance.leader_note (fall back to the linked self-report reason only if the note is blank).
  - `leader_confirm` can never be DID_NOT_ATTEND.
  - DERIVED absence (FP-323): no attendance row and no self-report row exist. There is nothing to read; the reason is the fixed text "Did not self-report, therefore no reason" (Joseph, 2026-12-29).
  - Removed members: `redact_removed_member_personal_text` (20261120000088) and the FP-236 migration (20261006000083) replace `reason` and `leader_note` with the literal '[removed]'. Treat '[removed]' and blank text as "no reason". (Derived absences are only created for active members.)
- Event name and date: events.name and events.start_datetime. Date display: formatEventDate(iso, timeZone) in src/lib/dateFormat.ts (FP-320). AttendancePercentageReport (app/admin/(shell)/reports/AttendanceReportBrowser.tsx, line ~264) does NOT receive timeZone today; ReportsBrowser.tsx (line ~152) renders it without it, and ReportsBrowser already has `timeZone` (used for the other views). Pass it.
- Scope: Leader-tier must only see assigned members. `resolveLeaderScope` is private in src/features/reports/report.service.ts (~line 44): null for Admin-tier, getAssignedMemberIds(...) for exactly-Leader-tier. FORBIDDEN_SCOPE is an existing canonical code (src/features/attendance-overrides/attendance-override.service.ts:45). Check Engineering Spec section 6 and how errorResponse maps it before choosing the status (403).
- The percentage view's table sits inside an `overflow-x-auto` wrapper, which CLIPS any absolutely positioned card, so the card must use a portal with fixed positioning (Implementation Plan 5). No createPortal exists in the repo today (checked with grep). `ranWith` (FP-321) records granularity and max percent of the run that produced the rows; extend it so the card uses the SAME date range and event types as that run, not the inputs as they are now.
- Existing precedent for a paged read: listActiveMemberLabels in report.repository.ts (FP-321).
- No migration expected: all columns exist. No prior DIP-FP-322.md in documentation/dips (checked).
- Invariants: read-only; official attendance only; tenant id from the JWT; reasons are NEVER written to the audit log (no write_audit_log call, and no report_export entry carries them), never to logs or Jira; the card endpoint responds with Cache-Control: no-store.
- Atlas has NOT verified: how the card looks in a browser or on a touch device.

### Implementation Plan
Phase 0 (in order): save this DIP verbatim to documentation/dips/DIP-FP-322.md, create feature/FP-322-absence-reason-card off CURRENT dev, re-verify the Grounding Check, then code. Do not stack.

1. Pure helpers: new src/features/reports/absenceReasons.ts (no imports, client-safe).
   - NO_REPORT_REASON = 'Did not self-report, therefore no reason'.
   - normalizeReason(raw): trimmed text, or null when empty/blank or equal to '[removed]'.
   - resolveAbsenceReason({ derived, confirmation_type, leader_note, self_report_reason }): { reason: string | null; source: 'member' | 'leader' | 'admin' | 'no_report' | null }. derived true -> { NO_REPORT_REASON, 'no_report' }. no_self_report_auto -> member reason. leader_reject -> leader_note as 'leader'. admin_override -> leader_note as 'admin', fallback to the self-report reason as 'member'. A recorded absence with no usable text -> { null, null }.
   - sortNewestFirst(items): by start_datetime descending, ties by event_name; returns a new array.
   - Export AbsenceItem = { event_id, event_name, start_datetime, reason: string | null, reason_source: 'member' | 'leader' | 'admin' | 'no_report' | null }.
2. Repository (additive only): in report.repository.ts add getAbsenceDetails(tenantId, { memberId, dateFrom, dateTo, eventTypeIds }): Promise<AbsenceItem[]>.
   - Call getEligibleAttendanceRows with memberIdFilter [memberId]; keep rows with attendance_status 'DID_NOT_ATTEND'.
   - Fetch events (id, name) for those event ids. For the NON-derived rows only, fetch `attendance` (event_id, confirmation_type, leader_note, self_report_id) for tenant + member + those events, then `member_attendance_reports` (id, reason) for the self_report_ids. Chunk any .in(...) list at 200 ids and page every read. All queries filter by tenant_id.
   - Build items with resolveAbsenceReason (derived rows use derived: true) and sortNewestFirst. Do NOT change any existing function, including getEligibleAttendanceRows.
3. Service (additive only): in report.service.ts add getAbsenceDetailsForMember(tenantId, callerId, callerRole, filters): resolves the scope with resolveLeaderScope; if the scope is not null and does not include memberId, throw serviceError('FORBIDDEN_SCOPE', ...); otherwise call the repository function. Admin-tier has no restriction.
4. Route: new app/api/reports/attendance/percentage/absences/route.ts. GET, requireRole('LEADER'); params member_id (required, UUID format), date_from and date_to (required, same validation as the percentage route), repeated event_type_id. Returns NextResponse.json({ data: { items } }) with header Cache-Control: no-store. Errors use the existing mapping pattern; FORBIDDEN_SCOPE -> 403; validation -> 400 VALIDATION_ERROR. Do not log reasons anywhere.
5. View (AttendancePercentageReport only):
   - Add prop timeZone; update ReportsBrowser.tsx to pass it. Extend ranWith with dateFrom, dateTo and eventTypeIds of the run.
   - In MEMBER rows (use the granularity of the run that produced the rows), when row.absent > 0, render the Absent number as a <button type="button"> (styled like text, dotted underline) with aria-haspopup="dialog" and aria-expanded. Count 0 stays plain text. Group and Community rows stay plain.
   - Open on: mouse hover (pointer type mouse only, ~150 ms delay, closes on leave unless pinned by a click), click/tap (toggles and pins), Enter/Space. Escape and clicking outside close it and return focus to the button. Only one card open at a time.
   - The card is rendered through createPortal into document.body, position: fixed, placed under the button from getBoundingClientRect, clamped inside the viewport, width min(90vw, 24rem), max-height ~16rem with overflow-y-auto. Close it on scroll and on window resize. role="dialog", aria-label "Absences for <member label>". Works in dark mode like the rest of the page.
   - Lines: the date (formatEventDate(start_datetime, timeZone)) and the event name, then the reason on its own line. A short source label before the reason ("Member:", "Leader:", "Admin:") when reason_source is member, leader or admin; the no_report text shown as is, in muted text; "No reason given" in muted text when reason is null.
   - Load lazily on first open: GET the new route with the run's range and event types; keep a per-run cache (Map keyed by member id, reset on every run) so reopening does not refetch. Show "Loading..." while fetching and, on failure, "Could not load the reasons. Try again." (never a raw error).
   - The CSV payload and onResult are unchanged.
6. Tests: new scripts/test-fp322-absence-card.ts (standalone tsx; scripts/ is gitignored, so force-add it; follow the assertLocalDb pattern and the in-memory fake database used in scripts/test-fp323-unreported-absent.ts, and say plainly that a fake is not a real database). Pure: normalizeReason (blank, spaces, '[removed]', real text trimmed); resolveAbsenceReason for each source, the admin fallback, a derived row, and a recorded row with no text; sortNewestFirst (newest first, ties by name, input not mutated). With the fake database (and the local Supabase stack if it is available), test getAbsenceDetails with planted rows: one absence of each recorded source; one derived absence (LOCKED event, no attendance, no self-report); an ATTENDED row and a Yes-pending slot (must not appear); an absence outside the date range and one outside the chosen event type (must not appear); another member's absence and another tenant's (must not appear); a '[removed]' reason (comes back as no reason); and the number of items must equal the `absent` figure of getAttendancePercentage for that member and filters. Test the service scope check: a Leader asking for an unassigned member gets FORBIDDEN_SCOPE. Include a case with more than 1,000 slots so paging is exercised.

### Files to Create/Modify
Create: src/features/reports/absenceReasons.ts, app/api/reports/attendance/percentage/absences/route.ts, scripts/test-fp322-absence-card.ts, documentation/dips/DIP-FP-322.md
Modify: src/features/reports/report.repository.ts (add getAbsenceDetails only), src/features/reports/report.service.ts (add getAbsenceDetailsForMember only), app/admin/(shell)/reports/AttendanceReportBrowser.tsx (AttendancePercentageReport only), app/admin/(shell)/reports/ReportsBrowser.tsx (pass timeZone to the percentage view only)
Must stay untouched (show `git diff dev <branch> -- <file>` with zero output): every existing function in report.repository.ts (including getEligibleAttendanceRows) and report.service.ts, app/api/reports/attendance/percentage/route.ts, src/features/reports/reportExport.ts, src/features/reports/reportExportAudit.service.ts, src/features/reports/attendanceThreshold.ts, src/features/reports/derivedAbsence.ts, the other report views, AdminSidebar.tsx, anything under supabase/.

### Migration Files (if applicable)
None.

### Branch Name
feature/FP-322-absence-reason-card

### Commit Message
FP-322: attendance % report — absence card with date, event and reason

### Pull Request Description
Plain GitHub markdown, no widgets. Map behavior to each acceptance criterion in Jira FP-322 (fetch the ticket and read it; Joseph's later decision of 2026-12-29 about derived absences is in FP-323): the absence count opens the card by mouse, touch and keyboard; each line shows date (community timezone), event name and reason, newest first, scrolling; "No reason given" for recorded absences without text; "Did not self-report, therefore no reason" for derived ones; reason sources verified in the code (state each and where it lives); Leader sees only assigned members; reasons never go to the audit log or Jira; percentage unchanged; works with the threshold filter and CSV; no migration. State the decisions: CSV stays counts only; the source label is an addition; '[removed]' is shown as "No reason given"; the card loads on first open and is cached per run. List deviations from this DIP with the reason. State exactly what was NOT tested (browser, touch device, dark mode, a Leader account, hosted database, and that the fake database is not a real one). Manual steps for Joseph (dev preview, as Admin):
1. Reports > Attendance % by Date Range, Member view, a range with real absences. Run it. Numbers in the Absent column that are above 0 look like buttons; zeros are plain.
2. Hover with the mouse: the card appears. Move away: it closes. Click: it stays open. Press Escape or click elsewhere: it closes.
3. Check a card: the date matches the community timezone (compare with the event on the Events page); newest first; the number of lines equals the Absent number; a member who never self-reported shows "Did not self-report, therefore no reason"; a member who said No shows their own reason with "Member:"; a leader reject or admin override shows its note with "Leader:" or "Admin:".
4. Use the keyboard: Tab to the number, Enter opens, Escape closes.
5. On a phone (or the browser's phone mode): tap the number, the card fits on the screen and scrolls if long.
6. Combine with the filter box (for example 75) and run: the card still opens and the lines still match the count. Change the dates in the form without running: the open card still shows the run that produced the table.
7. Press Export CSV: counts only, no reasons. In Audit Logs the export entry has no reasons.
8. If you have a Leader account: the numbers open cards for that leader's members only.

### Jira Linkage
- PDEEpicID: FP-36
- PDEStoryID: FP-322

### Stop Point
Save this DIP verbatim to documentation/dips/DIP-FP-322.md and do not append executor notes, observations, or any other content to that file after the initial save. Executor observations belong exclusively in the PR description. Branch off current dev and open the PR with gh pr create --base dev; quote the base in your report and do NOT stack it on any other branch. Do not apply any migration (there is none) and do not merge: Joseph tests and merges manually. tsc and npm run build must pass. Include full diffs for every file in your completion report per Section 5, rule 13, not a summary. Joseph will not run git or deploy scripts in this folder while you work.
