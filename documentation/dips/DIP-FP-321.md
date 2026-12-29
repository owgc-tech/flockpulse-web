# DIP — FP-321 (Web): Attendance % report — show members at or below a chosen percentage, with a list of those who have no data

### Not covered — deliberately excluded
- FP-322 (the absence-reason card with dates). It comes after this story, on the same report. Do not start it.
- COMMUNITY granularity. It is one row, so the filter does not apply there.
- An "at or above" filter, preset buttons (50/75/90), or a filter on the Yearly Matrix or any other report.
- How the percentage is computed. Weighted, official attendance only, pending slots excluded (FP-130). Unchanged.
- Which rows the report shows when NO threshold is entered. MEMBER still lists only members with at least one resolved slot; GROUP still lists every group. The only addition without a threshold is the "no data" line.
- Putting the no-data list into the CSV (the CSV holds exactly the table columns).
- Leave, cancelled-event or excused-absence rules. Not decided yet.
- Mobile, migrations, any change to the other report functions.

### Story Summary
On "Attendance % by Date Range" an Admin (or a Leader, for their own members) can type a percentage, for example 75, and see only the members whose attendance rate is that number or lower, lowest first, so they can follow up. Joseph's decisions (2026-12-28): inclusive (75 means 75 and under); sorted lowest first; members with no data are never shown as 0%. Under the table the report says "N members have no data" and the user can open that line to see who they are. It works at Member and Group granularity. The CSV export from FP-320 exports the filtered rows.

### Repo Target
Web (Next.js), owgc-tech/flockpulse-web. Depends on FP-320 being merged (it is: PR #292, on dev). No mobile and no migration.

### Grounding Check
Read by Atlas on 2026-12-29 from a clone of dev at a27be2f. RE-VERIFY every line first. If a claim is wrong, STOP and report before coding.
- src/features/reports/report.repository.ts:
  - getEligibleAttendanceRows (~line 375) returns one row per expected slot (event_attendees) for COMPLETED or LOCKED events in the range; attendance_status is null while a slot is still pending.
  - roundToOneDecimal (~line 450) returns null when present+absent is 0; otherwise the percent with one decimal.
  - getAttendancePercentage (~lines 589-686): MEMBER returns one row per member who has at least one RESOLVED slot, so a MEMBER row's percent is never null and a member with no resolved slot is NOT returned at all. GROUP returns one row for EVERY group passed in, with percent null when the group has no resolved slot. COMMUNITY returns one row. resolveMemberIdFilter (line 17) returns null for Admin-tier (unrestricted) or an array for Leader-tier; an empty array makes the function return [] early.
- src/features/reports/report.service.ts lines 93-105: getAttendancePercentage resolves the Leader scope, throws FORBIDDEN_ROLE for COMMUNITY + Leader-tier, and is the only caller of the repository function. Its only caller is app/api/reports/attendance/percentage/route.ts.
- app/api/reports/attendance/percentage/route.ts: GET, requireRole('LEADER'); validates date_from, date_to, granularity; resolves the groups list for GROUP; returns NextResponse.json({ data }); errors with a .code map to 403 for FORBIDDEN_ROLE, else 400.
- app/admin/(shell)/reports/AttendanceReportBrowser.tsx, AttendancePercentageReport (~lines 263-393): state eventTypeIds/dateFrom/dateTo/granularity/rows; handleRun fetches the route, then calls onResult({ reportKey: 'attendance-percentage', ...buildAttendancePercentageExport(data, granularity), filters: { date_from, date_to, granularity, event_type_ids }, rowCount }). Empty state text is "No attendance records match these filters." when rows is empty.
- src/features/reports/reportExport.ts: ExportFilters interface (no max_percent today). src/features/reports/reportExportAudit.service.ts: validateReportExportAudit allows only the listed filter keys and rejects unknown keys (FP-320). It must be extended for max_percent, or the export of a filtered report will be refused.
- members.deleted_at exists (migration 20260629000001); listMembers() in src/features/members/service.ts excludes deleted members by default (active = deleted_at IS NULL). memberDisplayName in src/features/members/memberDisplay.ts is pure and never falls back to an email.
- No prior DIP-FP-321.md; no max_percent anywhere in src/ or app/.
- Invariants: read-only. No attendance, event_attendees or formation writes. Leader scoping unchanged: a Leader's "no data" list is limited to their assigned members (resolveLeaderScope). Tenant id comes from the JWT. Nothing is written to the audit log except the existing FP-320 export entry (ids, dates, counts, and now max_percent).
- Atlas has NOT verified: a browser rendering, and how many members an Admin's "no data" list will hold in real data (it includes every active member without a resolved slot, such as staff and test accounts). Say what you could not test.

### Implementation Plan
Phase 0 (in order): save this DIP verbatim to documentation/dips/DIP-FP-321.md, create feature/FP-321-attendance-percent-threshold off CURRENT dev, re-verify the Grounding Check, then code. Do not stack.

1. Pure helpers: new src/features/reports/attendanceThreshold.ts (no imports except types).
   - parseMaxPercent(raw: string | null | undefined): { ok: true; value: number | undefined } | { ok: false; message: string }. Empty or missing gives ok with value undefined. Accept only /^\d+(\.\d+)?$/ and a value from 0 to 100 (so "abc", "-1", "101", "1e2", "NaN" are rejected). Message: "max_percent must be a number from 0 to 100".
   - filterAtOrBelow(rows, maxPercent): keep rows whose percent is not null and percent <= maxPercent (percent is already rounded to one decimal, compare with that), sorted by percent ascending, ties by label (localeCompare).
   - computeNoDataMembers(scopedMembers: {id, label}[], memberIdsWithData: Set<string> | string[]): {key, label}[] — scoped members whose id is not in the set, sorted by label.
2. Repository (additive only): in report.repository.ts add listActiveMemberLabels(tenantId, memberIds: string[] | null): Promise<{ id: string; label: string }[]> — members of the tenant with deleted_at IS NULL, restricted to memberIds when it is not null (null means every active member), label built with memberDisplayName. Do NOT change getAttendancePercentage or any existing function.
3. Service (additive only): in report.service.ts add getAttendancePercentageReport(tenantId, callerId, callerRole, filters & { maxPercent?: number }) returning { rows, meta } where meta is null for COMMUNITY and otherwise { total_with_data, no_data: { kind: 'member' | 'group', count, items: {key, label}[] } }.
   - It calls the existing getAttendancePercentage(...) unchanged (so the COMMUNITY + Leader FORBIDDEN_ROLE rule and Leader scoping stay exactly as they are).
   - If maxPercent is set and granularity is COMMUNITY: throw serviceError('VALIDATION_ERROR', ...) (canonical code; check Engineering Spec section 6).
   - MEMBER: total_with_data = rows.length. no_data = computeNoDataMembers(listActiveMemberLabels(tenantId, leaderScope), keys of rows). The Leader scope is the same resolveLeaderScope result already used by this service (null for Admin-tier).
   - GROUP: total_with_data = rows with percent not null. no_data.items = the groups whose percent is null (kind 'group').
   - rows returned = filterAtOrBelow(rows, maxPercent) when maxPercent is set, otherwise the rows exactly as today (same order).
   - A Leader with no assigned members: rows [] and no_data count 0 (no error).
4. Route: in app/api/reports/attendance/percentage/route.ts read max_percent, run parseMaxPercent, return 400 VALIDATION_ERROR with its message on failure, call getAttendancePercentageReport, and return NextResponse.json({ data: rows, meta }). `data` stays an array so the existing shape and the FP-320 export keep working. Keep the existing error mapping.
5. Audit and export filters. In reportExport.ts add max_percent?: number to ExportFilters. In reportExportAudit.service.ts accept max_percent as a finite number from 0 to 100 (and keep rejecting every other unknown key); add it to the stored filters.
6. View (AttendancePercentageReport only; do not touch the other views):
   - New state maxPercent (string). A labelled number input (label "Show only at or below (%)", placeholder "e.g. 75", min 0, max 100, step any), placed with the other filters. Shown only when granularity is MEMBER or GROUP; clear it when the user switches to COMMUNITY.
   - handleRun: if maxPercent is not empty and parseMaxPercent fails, show the error and do not run. Otherwise send max_percent in the query string when set.
   - Keep the response meta in state. When a threshold was used and rows exist, show above the table: "Showing X of Y members at or below 75%" (use "groups" for GROUP; X = rows.length, Y = meta.total_with_data).
   - Empty states: threshold set and total_with_data > 0 and rows empty: "No members are at or below 75% in this date range." (groups for GROUP). Otherwise keep the existing "No attendance records match these filters."
   - Under the table (and also when rows are empty): when meta.no_data.count > 0, render a native <details> with <summary> "N members have no data" ("1 member has no data"; groups for GROUP), which lists the names when opened, plus one short line: "No completed event with a recorded outcome in this date range." Keyboard-accessible by default. Hide it when count is 0.
   - onResult payload: rows are the filtered rows already returned by the API; rowCount = rows.length; filters gain max_percent (number) only when it was used in that run.
7. Tests: new scripts/test-fp321-attendance-threshold.ts (standalone tsx; scripts/ is gitignored so force-add it; follow the assertLocalDb pattern used by scripts/test-fp320-csv-export.ts). Cover: parseMaxPercent (empty, "75", "75.5", "0", "100", and rejects "abc", "-1", "101", "1e2", "NaN", " 75"); filterAtOrBelow (75.0 included at 75, 75.1 excluded, 0 and 100 edges, null excluded, sorted ascending, ties by label, input not mutated); computeNoDataMembers (some, none, all, empty scope); the extended audit validator (accepts max_percent 75 and 82.5; rejects 101, -1, "75", NaN). Also, if the local Supabase stack is available, add a DB-backed check of listActiveMemberLabels and getAttendancePercentageReport with planted rows: a member with resolved slots, a member with none, a soft-deleted member (must NOT be listed), a member of another tenant (must NOT be listed), and a Leader scope that limits the no-data list. If the local stack is not available, say so plainly under "not tested".

### Files to Create/Modify
Create: src/features/reports/attendanceThreshold.ts, scripts/test-fp321-attendance-threshold.ts, documentation/dips/DIP-FP-321.md
Modify: src/features/reports/report.repository.ts (add listActiveMemberLabels only), src/features/reports/report.service.ts (add getAttendancePercentageReport only), app/api/reports/attendance/percentage/route.ts, app/admin/(shell)/reports/AttendanceReportBrowser.tsx (AttendancePercentageReport only), src/features/reports/reportExport.ts (ExportFilters only), src/features/reports/reportExportAudit.service.ts (accept max_percent)
Must stay untouched (show `git diff dev <branch> -- <file>` with zero output, except where listed above): the body of getAttendancePercentage in the repository and in the service, getAttendanceMatrixByEventType, app/api/reports/attendance/route.ts, app/api/reports/attendance/matrix/route.ts, app/admin/(shell)/reports/ReportsBrowser.tsx, RsvpReportBrowser.tsx, AdminSidebar.tsx, anything under supabase/.

### Migration Files (if applicable)
None.

### Branch Name
feature/FP-321-attendance-percent-threshold

### Commit Message
FP-321: attendance % report — filter at or below a percentage, list members with no data

### Pull Request Description
Plain GitHub markdown, no widgets. Map behavior to each acceptance criterion in Jira FP-321 (fetch the ticket and read it): the 0-100 box (empty means no filter); inclusive filter, lowest first; no-data members never shown as 0%; the "N members have no data" line that opens to show who; weighted percent and official attendance unchanged; Leader scope unchanged (their no-data list covers only their assigned members); works with the date range, event types and CSV export; filtering is done in the API so the export matches. State the decisions: compared against the percent as displayed (one decimal); COMMUNITY rejects max_percent; the no-data line also appears without a threshold; the no-data list is not in the CSV; data stays an array and meta is a new sibling key. List deviations from this DIP with the reason. State exactly what was NOT tested (browser, dark mode, a Leader account, hosted database, local database if not run). Manual steps for Joseph (on the dev preview, as Admin):
1. Reports > Attendance % by Date Range. Pick a range with real events and run it with no threshold. The table looks as before; a "N members have no data" line appears under it if any.
2. Type 75 and run. Only members at 75.0% or lower appear, lowest first, and a "Showing X of Y members at or below 75%" line shows.
3. Type 0 and run (only members at exactly 0%), then 100 (everyone with data). Type 101 or abc: a clear error and no request.
4. Open the "no data" line. Names appear. Compare a name with the Members page: a member who was invited to no completed event in that range should be there; a removed member must not be.
5. Switch to Group: the box still works and the line says groups. Switch to Community: the box disappears.
6. With a threshold set, press Export CSV. The file has only the filtered rows. In Audit Logs, the report_export entry shows max_percent in its filters and no names.
7. If you have a Leader account: only that leader's members appear in the table and in the no-data list.

### Jira Linkage
- PDEEpicID: FP-36
- PDEStoryID: FP-321

### Stop Point
Save this DIP verbatim to documentation/dips/DIP-FP-321.md and do not append executor notes, observations, or any other content to that file after the initial save. Executor observations belong exclusively in the PR description. Branch off current dev and open the PR with gh pr create --base dev; quote the base in your report and do NOT stack it on any other branch. Do not apply any migration (there is none) and do not merge: Joseph tests and merges manually. tsc and npm run build must pass. Include full diffs for every file in your completion report per Section 5, rule 13, not a summary. Joseph will not run git or deploy scripts in this folder while you work.
