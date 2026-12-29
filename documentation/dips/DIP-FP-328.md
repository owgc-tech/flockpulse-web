# DIP — FP-328 (Web): Attendance % report — hide removed members from the Member list

### Not covered — deliberately excluded
- Community and Group totals: unchanged (Community keeps removed members' past attendance).
- Yearly matrix: verify only and report. Do NOT change it.
- No migration, no mobile change, no change to the Absence card (FP-322).

### Story Summary
On the Attendance % by Date Range report, Member granularity, removed members appear as rows named "Deactivated User" or "Self-deleted User". They are anonymous shells, so the rows are useless. Hide them from the Member list.

### Repo Target
Web (flockpulse-web) only.

### Grounding Check
Atlas read (dev tip 066fab4): in src/features/reports/report.repository.ts, getAttendancePercentage (about lines 689-737), MEMBER branch builds rows from resolvedRows, then queries members with select('id, first_name, last_name') and no deleted_at check. Removal (remove_member, migration 20261004000078) sets members.deleted_at and renames the row to "Deactivated User" or "Self-deleted User". Active member = members.deleted_at IS NULL (already used in getEligibleAttendanceRows and listActiveMemberLabels).
Atlas did NOT verify: whether the yearly matrix or the CSV export build their own member list. Re-verify everything above first. If a claim is wrong, say so in the PR description.
No invariant is touched (no attendance lifecycle, tenant or privacy change). No new table, function or error code.

### Implementation Plan
1. Re-read getAttendancePercentage MEMBER branch.
2. In the members lookup, also select deleted_at. Build the result only from members whose deleted_at is null. Rows for removed members are dropped. A member id missing from the lookup keeps today's behavior (label '').
3. Keep the filter in a small pure helper (for example in attendanceThreshold.ts or a new file under src/features/reports) so it can be tested without a database.
4. Check that the "Showing X of Y" line, the max_percent filter and the "N members have no data" list still agree with the new rows (they should, since they use the returned rows).
5. Check the CSV export path (reportExport.ts and the export route): confirm it uses the same function, so removed members vanish there too. If it uses a different path, STOP and report; do not change it.
6. Verify only: look at the yearly matrix path. State in the PR whether removed members appear there. Do not change it.
7. Write scripts/test-fp328-hide-removed.ts (the repo gitignores scripts/, so force-add it): active member kept, removed member dropped, removed member's counts do not appear, a member with no deleted_at kept, Group and Community results unchanged. Run tsc --noEmit and the existing report scripts (fp320, fp321, fp322, fp323). Say what you could not test (real database, browser).

### Files to Create/Modify
- src/features/reports/report.repository.ts (MEMBER branch only)
- the helper file chosen in step 3
- scripts/test-fp328-hide-removed.ts (force-add)
- documentation/dips/DIP-FP-328.md
Nothing else. Show `git diff dev [branch] --` with zero output for report.service.ts, derivedAbsence.ts, absenceReasons.ts and AttendanceReportBrowser.tsx.

### Migration Files
None.

### Branch Name
feature/FP-328-hide-removed-members-report

### Commit Message
FP-328: hide removed members from the Attendance % member list

### Pull Request Description
Plain GitHub markdown. Map behavior to each acceptance criterion in FP-328. List deviations with reasons. State what was NOT tested (hosted database, browser). Include manual steps for Joseph: on the dev preview run Attendance % by Date Range, Member granularity, and confirm no "Deactivated User" or "Self-deleted User" rows; run Community granularity and confirm the numbers did not change; export CSV and confirm it matches the screen. Report the yearly matrix finding.

### Jira Linkage
- PDEEpicID: FP-36
- PDEStoryID: FP-328

### Stop Point
First action: save this DIP verbatim to documentation/dips/DIP-FP-328.md. Never append to it afterwards. Executor observations go only in the PR description. Branch off current dev; open the PR with `gh pr create --base dev`; quote the base in your report; do NOT stack. Do not apply any migration to a remote database and do not merge. Joseph tests and merges manually. Include full diffs for every file in your completion report, not a summary. Joseph and Claude Code share one folder: do not run git or deploy commands in it until CC reports.
