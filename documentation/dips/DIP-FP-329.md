# DIP — FP-329 (Web): CSV exports — add a non-attendance reason column

### Not covered — deliberately excluded
- RSVP CSV (already has a Reason column) and the yearly matrix CSV: no change.
- Attendance % Group and Community CSVs: NO reason column.
- Screen tables: no visible change. Audit log: unchanged (ids and counts only).
- Attendance Detail rows whose Status is not "Did Not Attend" (for example Unresponded): Reason stays blank. Do NOT change how the Detail report decides a Status.
- Who appears in the Detail report (removed members): not touched here.
- No migration, no mobile change.

### Story Summary
Joseph decided (2026-12-29) that the member CSV exports must show why a member did not attend. Earlier stories kept reasons out of CSV files on purpose (comments in absenceReasons.ts and reportExport.ts say so); this story reverses that deliberately. Two exports change:
1. Attendance % by Date Range, MEMBER granularity: new last column "Absence reasons". One cell per member that lists every absence (date, event, reason), newest first.
2. Attendance Detail: new last column "Reason", filled only on rows whose Status is Did Not Attend.

### Repo Target
Web (flockpulse-web) only.

### Grounding Check
Atlas read on dev (tip 83fa0fc):
- CSV files are built in the browser from the rows the screen loaded: AttendanceReportBrowser.tsx calls buildAttendancePercentageExport(data, granularity) / buildAttendanceDetailExport(data, timeZone) when the run finishes and hands an ExportPayload to ReportsBrowser, which writes the audit entry first (POST /api/reports/export-audit, ids and counts only), then downloads.
- buildAttendancePercentageExport currently returns headers [Member|Group|Community, Present, Absent, Percent]. buildAttendanceDetailExport returns [Event, Date, Member, Self-Report, Official Attendance, Status]. Both are in src/features/reports/reportExport.ts.
- getAbsenceDetails (report.repository.ts, FP-322) already finds one member's absences and resolves each reason with resolveAbsenceReason (absenceReasons.ts: derived absence = NO_REPORT_REASON; no_self_report_auto = member's reason; leader_reject = leader_note; admin_override = admin note else member reason; '[removed]' and blank become null). It is built on getEligibleAttendanceRows and is single-member.
- getAttendancePercentage MEMBER branch (FP-328) now drops removed members.
- getAttendanceDetail rows (report.repository.ts, around lines 225-345) carry self_report_status only; Atlas did NOT verify whether that function reads the attendance table (confirmation_type, leader_note, self_report_id) or applies deriveSlotAttendance. Verify first.
Re-verify all of this first. If a claim is wrong, say so in the PR description.
Invariants: official attendance stays the only source for reports; reasons are personal text: access is the same as the screen (Admin tier all, Leader only assigned members via resolveLeaderScope, which getAttendancePercentage already applies). Never put reason text in the audit log, logs, console output or error messages.

### Implementation Plan
Server, Attendance % (MEMBER only):
1. Add a batched repository function (for example getAbsenceDetailsForMembers) that returns, for the members of the rows being returned, their absences as AbsenceItem-like entries {event_name, start_datetime, reason}. It must be built on getEligibleAttendanceRows with the same filters (dates, event types, memberIdFilter = the scoped members) so its count per member equals the row's Absent number. Batch: no per-member loop of queries. Page every read (max_rows is 1000) and chunk .in() lists (200), as getAbsenceDetails and getEligibleAttendanceRows already do. Reuse resolveAbsenceReason; do not copy its rules. Prefer extracting the shared lookup from getAbsenceDetails into one helper used by both, without changing getAbsenceDetails output (its tests must still pass).
2. In getAttendancePercentageReport (report.service.ts) for granularity MEMBER only, attach to each returned row an optional field absences: {event_name, start_datetime, reason}[] (newest first via sortNewestFirst). Leader scope is already applied to rows; request reasons only for the rows returned. GROUP and COMMUNITY responses must be byte-identical to today (no new field).
3. The route returns the new field inside data rows. Keep Cache-Control: no-store on this route response if it is not already set; the reason text is personal.
Client:
4. In reportExport.ts add a pure, tested formatter that turns a member's absences into one cell: entries newest first, each "YYYY-MM-DD Event name: reason" (date via formatIsoDateInTimeZone with the screen's timeZone), joined with " | ". A recorded absence with no reason text becomes "(no reason given)". A derived absence uses NO_REPORT_REASON (already the resolved reason). Nothing for a member with zero absences (empty cell).
5. buildAttendancePercentageExport takes timeZone and, for MEMBER, adds header "Absence reasons" as the LAST column. GROUP and COMMUNITY keep the exact current headers and rows. Update the call site in AttendanceReportBrowser.tsx (it must pass timeZone; ReportsBrowser already passes timeZone to the shell).
6. The on-screen table must not change (do not render the new field; the FP-322 card keeps fetching its own data).
Attendance Detail:
7. Extend the detail repository function so each row carries reason: string | null, resolved with the SAME resolveAbsenceReason logic, only for rows with status DID_NOT_ATTEND; null for every other status. Batch and page like step 1. If the detail function does not read confirmation_type / leader_note / self_report_id today, add reads for just what is needed. Do not change any existing field or Status.
8. buildAttendanceDetailExport adds header "Reason" as the LAST column (value or empty). Screen unchanged.
General:
9. CSV safety: confirm buildCsv (src/features/reports/csv.ts) quotes cells that contain commas, double quotes or line breaks, and that reasons beginning with = + - @ cannot run as a spreadsheet formula (check whether a formula-injection guard exists; if not, add the standard one: prefix such a cell with an apostrophe) and add tests for it. Say in the PR what you found.
10. Update the two comments that say reasons never go to the CSV, so they are true again (absenceReasons.ts header, reportExport.ts header). State that the audit entry still carries no reasons.
11. Tests: scripts/test-fp329-csv-reasons.ts (force-add; scripts/ is gitignored): formatter (ordering, separator, no reason, derived, empty), header sets for MEMBER / GROUP / COMMUNITY / Detail, GROUP and COMMUNITY unchanged, Detail Reason only on Did Not Attend rows, comma/quote/newline/formula cells, per-member absence count equals the Absent number, Leader scope respected (use the existing fake-database approach of the FP-322/FP-323 scripts), removed text '[removed]' never appears. Update the FP-320 test only where the percentage headers legitimately change. Run tsc --noEmit and the fp320, fp321, fp322, fp323, fp328 scripts. State what you could not test (real database, browser, Excel).

### Files to Create/Modify
- src/features/reports/report.repository.ts, report.service.ts, reportExport.ts, absenceReasons.ts (comment only), csv.ts (only if a formula guard is needed)
- app/api/reports/attendance/percentage/route.ts (only if needed for the new field or no-store)
- app/admin/(shell)/reports/AttendanceReportBrowser.tsx (call sites and types only; no visible change)
- scripts/test-fp329-csv-reasons.ts, scripts/test-fp320-csv-export.ts (only if headers change)
- documentation/dips/DIP-FP-329.md
Nothing else. Show `git diff dev [branch] --` with zero output for app/api/reports/export-audit/route.ts and src/features/reports/reportExportAudit.service.ts.

### Migration Files
None.

### Branch Name
feature/FP-329-csv-absence-reasons

### Commit Message
FP-329: add a non-attendance reason column to the member CSV exports

### Pull Request Description
Plain GitHub markdown. Map behavior to each acceptance criterion in FP-329. List deviations from the DIP with reasons. State what was NOT tested (hosted database, browser, Excel). Include manual steps for Joseph: on the dev preview, run Attendance % (Member) with Community Assembly selected and export the CSV; confirm the last column lists each person's absences and that a member with 3 absences has 3 entries; spot-check one against the absence card; export Group and Community and confirm no new column; export Attendance Detail and confirm Reason is filled only on Did Not Attend rows; open the files in Excel.

### Jira Linkage
- PDEEpicID: FP-36
- PDEStoryID: FP-329

### Stop Point
First action: save this DIP verbatim to documentation/dips/DIP-FP-329.md. Never append to it afterwards. Executor observations go only in the PR description. Branch off current dev; open the PR with `gh pr create --base dev`; quote the base in your report; do NOT stack. Do not apply any migration to a remote database and do not merge. Joseph tests and merges manually. Include full diffs for every file in your completion report, not a summary. Joseph and Claude Code share one folder: do not run git or deploy commands in it until CC reports.
