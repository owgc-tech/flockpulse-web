# DIP — FP-320 (Web): one Reports page with a report dropdown and CSV export

### Not covered — deliberately excluded
- Excel and PDF export. Joseph dropped them on 2026-12-28. CSV only.
- The "Attendance % at or below a number" filter (FP-321) and the absence-reason card (FP-322). They are separate stories that come after this one, on the same report. Do not start them.
- Any change to how a report is queried or how percentages are computed. Every report keeps its existing API route and its existing numbers.
- Audit Logs stays its own sidebar item. It is a log viewer, not a report.
- A CSV of the RSVP per-event summary table. The RSVP export is the member-level detail table only (Atlas default; can be added later as its own dropdown entry).
- Keeping filters and results when the user switches reports (v1: switching resets that report).
- Mobile. There are no report screens on mobile.
- Any new reports and anything about leave, cancelled events or anonymity.

### Story Summary
Today the Reports menu has two sidebar items, "RSVP Report" and "Attendance Report". The Attendance page stacks the detail table, a collapsible Yearly Matrix and a collapsible Attendance % section, so the user scrolls past everything. Joseph's decision (2026-12-28): ONE Reports page. ONE dropdown lists ALL reports, with group separators by nature (RSVP, Attendance). Choosing a report shows only that report and its filters. On the same row as the dropdown, right-aligned, is an "Export CSV" button that exports exactly what the last run showed. Every export writes one audit entry that holds ids, dates and counts only, never names or reasons. The two old sidebar items become one "Reports" item. The old URLs keep working.

### Repo Target
Web (Next.js), owgc-tech/flockpulse-web. No dependency on the mobile repo. No migration.

### Grounding Check
Read by Atlas on 2026-12-29 from a clone of dev at 4a1f442. RE-VERIFY every line below first. If any claim is wrong, STOP and report it before coding.
- src/components/admin/AdminSidebar.tsx lines ~70-74: a label group "Reports" with children RSVP Report (/admin/reports/rsvp, adminOnly false), Attendance Report (/admin/reports/attendance, adminOnly false), Audit Logs (/admin/audit-logs, adminOnly true). Rendering: top-level leaves, label groups (filter children by adminOnly), the Restore group. `isActive` is a prefix match.
- app/admin/(shell)/reports/page.tsx (5 lines) only redirects to /admin/reports/rsvp.
- app/admin/(shell)/reports/rsvp/page.tsx and attendance/page.tsx are Server Components. Each checks isLeaderTierOrAbove(role) and fetches listMembers, listGroups, listEventOptions; attendance also fetches listEventTypes. They render RsvpReportBrowser and AttendanceReportBrowser.
- RsvpReportBrowser.tsx: Props {events, groups, members, token}. One "Run Report" fetches /api/reports/rsvp (detail) and /api/reports/rsvp/summary and shows two tables. Detail columns: Event, Date, Member (first+last), RSVP (label), Reason.
- AttendanceReportBrowser.tsx (528 lines): the default export is the DETAIL report (filters event date, event, group, member, From, To; columns Event, Date, Member, Self-Report, Official Attendance, Status). It also renders AttendanceMatrixSection (a <details>, "Yearly Matrix by Event Type", fetches /api/reports/attendance/matrix) and AttendancePercentageSection (a <details>, "Attendance % by Date Range", fetches /api/reports/attendance/percentage with date_from, date_to, granularity MEMBER|GROUP|COMMUNITY and event_type_id repeated). EventTypeCheckboxList and formatPercent are shared helpers in the file.
- Dates on both detail tables are shown with new Date(x).toLocaleDateString() (the browser's timezone, not the community's).
- All report API routes are GET with requireRole('LEADER'). Leader-tier scoping is in src/features/reports/report.service.ts (resolveLeaderScope). COMMUNITY granularity throws FORBIDDEN_ROLE for Leader-tier. None of this changes.
- No CSV or download code exists in the repo (grep found only URL.createObjectURL for an image preview in CommunitySettingsForm.tsx).
- audit_logs (migration 20260629000017): entity_id is UUID NOT NULL; entity_type and action are free text with no CHECK. write_audit_log(p_tenant_id, p_entity_type, p_entity_id, p_action, p_actor_id, p_before, p_after) was replaced in migration 20261006000083 (FP-236: audit entries keep ids, not names); for an unknown entity_type it passes the JSON through unchanged. There is a TypeScript precedent for calling it: src/features/formation/talk-completions.service.ts line ~110, serviceClient().rpc('write_audit_log', {...}). So this story needs NO migration.
- AuditLogBrowser.tsx lines 32-33 hold suggestion lists ENTITY_TYPE_OPTIONS and ACTION_OPTIONS. Rows show entity_type, action, actor, and a "View diff" that prints before/after JSON, so a new entry type will display with no other change.
- Community timezone: tenants.timezone (migration 20260811000071), returned by getTenantSettings(tenantId) in src/features/tenant/service.ts. There is a precedent for date-in-tenant-timezone: toTenantDateString in src/features/tasks/autoAssign.service.ts (~line 37). Read it and follow the same approach, but do NOT modify autoAssign.
- Invariants: read-only feature. No writes to attendance, event_attendees or formation. Admin ⊇ Leader scoping is unchanged. Tenant id always comes from the JWT. FP-236: audit payloads contain ids, dates and counts only.
- Atlas could NOT verify: how the native <select> with <optgroup> looks in dark mode, and anything that needs a browser. Say what you could not test.
- Prior work: no DIP-FP-320.md exists.

### Implementation Plan
Phase 0 (in order): save this DIP verbatim to documentation/dips/DIP-FP-320.md, then create feature/FP-320-reports-dropdown-csv-export off CURRENT dev, then re-verify the Grounding Check, then code. Do not stack on any branch.

1. CSV helper (pure, client-safe, no imports): src/features/reports/csv.ts
   - neutralizeFormula(s): if a STRING starts with =, +, -, @, tab or carriage return, prefix a single quote. Never applied to typeof number.
   - escapeCsvCell(value: string | number | null): null/undefined become an empty cell; numbers as plain text; strings neutralized, then wrapped in double quotes (inner quotes doubled) when they contain comma, quote, CR or LF.
   - buildCsv(headers: string[], rows: (string|number|null)[][]): string. Lines end with CRLF. The string starts with a UTF-8 BOM (﻿) so Excel reads accented names correctly. Header cells go through the same escaping.
2. Date helper (pure, client-safe): src/lib/dateFormat.ts
   - formatEventDate(iso, timeZone): same look as today's toLocaleDateString(), but in the community timezone.
   - formatIsoDateInTimeZone(iso, timeZone): YYYY-MM-DD in that timezone (used in CSV cells and in file names). An event at 23:30 in Toronto, which is the next day in UTC, must give the Toronto date.
3. Export table builders (pure): src/features/reports/reportExport.ts
   Each returns { headers, rows } and mirrors the columns the screen shows, in the same order, as plain text (nulls become empty cells, no "—").
   - buildRsvpDetailExport(rows, timeZone): Event, Date (ISO), Member, RSVP, Reason. RSVP label as on screen.
   - buildAttendanceDetailExport(rows, timeZone): Event, Date (ISO), Member, Self-Report, Official Attendance, Status. Same text as on screen (raw enum text for Self-Report and Official Attendance; the Status label).
   - buildAttendanceMatrixExport(result): Member, then for each year: "<year> Present", "<year> Absent", "<year> %".
   - buildAttendancePercentageExport(rows, granularity): first header "Member"/"Group"/"Community", then Present, Absent, Percent (a number with one decimal, or an empty cell for no data).
   - exportFileName(reportKey, isoDate): "flockpulse-<report-key>-<YYYY-MM-DD>.csv".
   Rule (Joseph, 2026-12-28): the CSV holds exactly the columns shown in the table. Nothing the screen does not show goes into the file.
4. Audit of exports. New route app/api/reports/export-audit/route.ts: POST, withAuth(requireRole('LEADER')). Body: { report_key, format, row_count, filters }.
   - Put validation and the write in src/features/reports/reportExportAudit.service.ts (pure validator exported separately so the test can call it).
   - report_key must be one of: rsvp, attendance-detail, attendance-matrix, attendance-percentage. format must be "csv". row_count must be an integer 0..100000. filters is an object whose ONLY allowed keys are event_id, group_id, member_id (UUID), date_from, date_to (YYYY-MM-DD), granularity (MEMBER|GROUP|COMMUNITY), event_type_ids (array of UUIDs, max 50). Unknown keys or wrong types give 400 VALIDATION_ERROR (canonical code; check Engineering Spec section 6 and do not invent one). No free text is ever accepted or stored.
   - Write with serviceClient().rpc('write_audit_log', { p_tenant_id: ctx.tenantId, p_entity_type: 'report_export', p_entity_id: crypto.randomUUID(), p_action: 'export', p_actor_id: ctx.memberId, p_before: null, p_after: { report_key, format, row_count, filters } }). Tenant and actor come from the JWT context, never from the body.
   - Success returns the JSON envelope { data: { recorded: true } }. An rpc error follows the same unexpected-error handling as the other routes in app/api/reports.
   - Honest limit, write it in the PR: row_count and filters are reported by the browser. The entry proves WHO exported WHICH report and WHEN. It cannot stop someone from copying the table by hand.
5. New shell, app/admin/(shell)/reports/ReportsBrowser.tsx ('use client'). Props: events, groups, members, eventTypes, timeZone, token, initialReport.
   - Top row: left, a labelled <select> "Report" built with native <optgroup>: group "RSVP" has "RSVP Report"; group "Attendance" has "Attendance Detail", "Yearly Matrix by Event Type", "Attendance % by Date Range". Right-aligned (ml-auto): a secondary-style "Export CSV" button.
   - Only the selected report's view is rendered. Changing the report clears the pending export payload.
   - Each view calls onResult(payload | null) after a run: payload = { reportKey, headers, rows, filters, rowCount }, built with the pure builders from the data it just loaded, using the filters of THAT run (not later edits to the inputs). null on error or before any run.
   - Export CSV is disabled (with a title hint "Run the report first") when there is no payload or rowCount is 0. On click: first await the audit POST. If it fails, show a short red message "Export could not be recorded, so the file was not downloaded. Try again." and do not download. If it succeeds, build the CSV, create a Blob (text/csv;charset=utf-8), download via a temporary <a download>, then revoke the object URL. File name from exportFileName with today's date in the community timezone.
   - Keyboard and screen-reader friendly: the select has a visible label and the button is a real <button>.
6. Views. In AttendanceReportBrowser.tsx remove the <details> wrappers and export three named views: AttendanceDetailReport (today's default-export body), AttendanceMatrixReport, AttendancePercentageReport. Keep all their state, fetch URLs, filters and tables byte-for-byte except what is needed to add the onResult prop and the timeZone-aware date. Keep EventTypeCheckboxList and formatPercent. Remove the old default export. RsvpReportBrowser.tsx: add props timeZone and onResult; use formatEventDate for the two Date columns; keep both tables on screen; the export is the detail rows only.
7. Pages. Replace app/admin/(shell)/reports/page.tsx with a Server Component that does the same auth and role gate (isLeaderTierOrAbove, redirect('/login')), fetches members, groups, events, eventTypes, and getTenantSettings(tenantId).timezone (fall back to 'America/Toronto' if the call fails, as the layout does for non-fatal settings), reads the optional ?report= query value, validates it against the four keys (anything else means "rsvp"), and renders a "Reports" heading plus ReportsBrowser. Change reports/rsvp/page.tsx to redirect('/admin/reports?report=rsvp') and reports/attendance/page.tsx to redirect('/admin/reports?report=attendance-detail'), with no other logic left in them.
8. Sidebar. In AdminSidebar.tsx replace the "Reports" label group with two top-level leaves in the same position: { href: '/admin/reports', label: 'Reports', adminOnly: false } and { href: '/admin/audit-logs', label: 'Audit Logs', adminOnly: true }. Change nothing else in the sidebar (no gating or other item changes).
9. AuditLogBrowser.tsx: add 'report_export' to ENTITY_TYPE_OPTIONS and 'export' to ACTION_OPTIONS. Nothing else.
10. Test script scripts/test-fp320-csv-export.ts (standalone tsx; scripts/ is gitignored so force-add it). Cover: escaping of commas, quotes and newlines; formula prefixes for = + - @ tab and CR; numbers are not prefixed; null becomes an empty cell; BOM and CRLF present; accented and non-Latin names survive; each builder's headers and row shape on small fixtures (including a member with no data in the percentage export); formatIsoDateInTimeZone for an event at 2026-12-29T04:30:00Z in America/Toronto gives 2026-12-28; exportFileName; the audit validator accepts a good body and rejects: unknown report_key, format other than csv, negative or fractional row_count, a non-UUID id, a bad date, an unknown filter key, and a filter value that is free text.

### Files to Create/Modify
Create: src/features/reports/csv.ts, src/features/reports/reportExport.ts, src/features/reports/reportExportAudit.service.ts, src/lib/dateFormat.ts, app/api/reports/export-audit/route.ts, app/admin/(shell)/reports/ReportsBrowser.tsx, scripts/test-fp320-csv-export.ts, documentation/dips/DIP-FP-320.md
Modify: app/admin/(shell)/reports/page.tsx, app/admin/(shell)/reports/rsvp/page.tsx, app/admin/(shell)/reports/attendance/page.tsx, app/admin/(shell)/reports/RsvpReportBrowser.tsx, app/admin/(shell)/reports/AttendanceReportBrowser.tsx, src/components/admin/AdminSidebar.tsx, app/admin/(shell)/audit-logs/AuditLogBrowser.tsx
Must stay untouched (show `git diff dev <branch> -- <file>` with zero output): every file under app/api/reports/ except the new export-audit route, src/features/reports/report.repository.ts, src/features/reports/report.service.ts, src/features/tasks/autoAssign.service.ts, anything under supabase/.

### Migration Files (if applicable)
None. write_audit_log already exists and already has a TypeScript caller. Do not add a migration. If you find the rpc is not callable from serviceClient() for this entity type, STOP and report instead of adding one.

### Branch Name
feature/FP-320-reports-dropdown-csv-export

### Commit Message
FP-320: single Reports page with report dropdown and CSV export

### Pull Request Description
Plain GitHub markdown, no widgets. Map behavior to each acceptance criterion in Jira FP-320 (fetch the ticket and read it): one dropdown with all reports and group separators; only the chosen report shown; Export CSV on the right of the dropdown row; CSV equals the shown table and is spreadsheet-safe (formula neutralized, header row, ISO dates in the community timezone, BOM); Leader scope and the Community rule unchanged; one audit entry per export with ids, dates and counts only; old URLs redirect. State the decisions: the optgroup headings act as the separators; RSVP export is the detail table only; switching reports resets the view; export is blocked if the audit write fails; the audit row count is reported by the browser. List every deviation from this DIP with the reason. State exactly what was NOT tested (browser, dark mode, real Excel opening, a Leader account, a hosted database). Manual steps for Joseph:
1. As Admin, open Reports in the left menu. Confirm the dropdown has the four reports under RSVP and Attendance headings, and that only the chosen one is shown.
2. Run each report, press Export CSV, open the file in Excel. Check the columns match the screen, names with accents look right, and dates are YYYY-MM-DD.
3. Admin > Audit Logs: filter entity "report_export". Check one entry per export, with no names in the diff.
4. Open /admin/reports/rsvp and /admin/reports/attendance directly. Both should land on Reports with the right report chosen.
5. As a Leader (if you have one to test): Reports works, only that leader's members appear, and the Community option still refuses.

### Jira Linkage
- PDEEpicID: FP-36
- PDEStoryID: FP-320

### Stop Point
Save this DIP verbatim to documentation/dips/DIP-FP-320.md and do not append executor notes, observations, or any other content to that file after the initial save. Executor observations belong exclusively in the PR description. Branch off current dev and open the PR with gh pr create --base dev; quote the base in your report and do NOT stack it on any other branch. Do not apply any migration (there is none) and do not merge: Joseph tests and merges manually. tsc and npm run build must pass. Include full diffs for every file in your completion report per Section 5, rule 13, not a summary. Joseph will not run git or deploy scripts in this folder while you work.
