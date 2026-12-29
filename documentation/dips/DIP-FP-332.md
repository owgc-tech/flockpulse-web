# DIP — FP-332 (Web): Event Types and Tasks tables scroll sideways on phones

THIS IS A NEW DIP. It does not replace any earlier DIP.

### Not covered — deliberately excluded
- No cards layout (that is a later story). This only makes the two tables swipeable.
- No other table files. Joseph tested these on his iPhone (portrait) and they work, so DO NOT TOUCH: Groups, Roles, Unavailability, TaskAutoAssignPanel, Events, Members, Invitations, the three Restore pages (Courses, Modules, Sessions).
- No logic, data, API, access-rule, RBAC or migration change. Mobile app (flockpulse-mobile) not involved.
- Landscape/menu-breakpoint work is FP-330, a separate story. Do not touch layout.tsx, AdminSidebar.tsx, AdminNavDrawer.tsx or CommunityBanner.tsx.

### Story Summary
On an iPhone in portrait, the Event Types page and the Tasks page cut off their last columns and cannot be swiped sideways. Cause: the table sits in a box with `overflow-hidden`, so anything wider than the phone is clipped. Fix: let the box scroll sideways (`overflow-x-auto`), keep the action cells on one line, and give the two pages a little more room on phones (`px-4`, desktop unchanged).

### Repo Target
Web (Next.js), repo owgc-tech/flockpulse-web. Styling only. No dependency on the mobile repo.

### Grounding Check
Read by Atlas on dev dc6c0cb (re-verify first; if a line below does not match, stop and report):
- app/admin/(shell)/event-types/EventTypesTable.tsx ~line 173: `<div className="overflow-hidden rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">` wrapping `<table className="w-full text-sm">`. Columns: Name, Code, Status, Events using, and an actions cell (`px-4 py-3 text-right`, Save/Cancel buttons in `flex justify-end gap-2`, or Archive/Restore).
- app/admin/(shell)/tasks/TasksTable.tsx ~line 172: same wrapper and table. Columns: Name, Status, actions. The Name cell holds a button with the name plus "Individual only" and "Always shown" pills, and in edit mode a column of inputs/checkboxes. The actions cell is `px-4 py-3 text-right`.
- app/admin/(shell)/event-types/page.tsx and app/admin/(shell)/tasks/page.tsx: outer `<div className="px-6 py-8">`, inner `mx-auto max-w-5xl`.
- Same fix already shipped for Invitations in FP-331 (PR #302): wrapper became `overflow-x-auto`, actions cell got `whitespace-nowrap`, page padding `px-4 md:px-6`. Use that as the pattern.
- Not verified: how the wrapper behaves with `overflow-x-auto` combined with the rounded border in Safari. Joseph tests on a phone.
- Invariants: no tenant, role, attendance or formation rule is touched. No new endpoint, table or error code. JSON-envelope and API-only rules do not apply (no API change).

### Implementation Plan
1. EventTypesTable.tsx: change the table's wrapper class from `overflow-hidden` to `overflow-x-auto` (keep rounded-xl, border, bg, dark classes exactly). Add `whitespace-nowrap` to the Code cell, Status cell, "Events using" cell and the actions cell. Leave the Name cell wrapping as it is.
2. TasksTable.tsx: same wrapper change. Add `whitespace-nowrap` to the Status cell and the actions cell only. Leave the Name cell as it is (it holds pills and the edit form).
3. event-types/page.tsx and tasks/page.tsx: change `px-6 py-8` to `px-4 py-8 md:px-6`. Nothing else.
4. Do not change any other class, text, handler, import or state. No refactor.

### Files to Create/Modify
Modify (exactly 4):
- app/admin/(shell)/event-types/EventTypesTable.tsx
- app/admin/(shell)/tasks/TasksTable.tsx
- app/admin/(shell)/event-types/page.tsx
- app/admin/(shell)/tasks/page.tsx
Create: documentation/dips/DIP-FP-332.md (this DIP, saved verbatim first, never appended).
No new test script (no pure logic). Run the checks below instead.

### Migration Files
None. Do not touch supabase/.

### Checks to run
- npx tsc --noEmit
- npm run lint on the 4 changed files if the project lint script allows it
- Re-run existing scripts and report counts: scripts/test-fp326-admin-nav.ts, test-fp328-hide-removed.ts, test-fp329-csv-reasons.ts, test-fp331-invitation-card.ts
- For every file this DIP says must stay untouched (the 10 table files listed above, layout.tsx, AdminSidebar.tsx, AdminNavDrawer.tsx, CommunityBanner.tsx), show `git diff origin/dev HEAD -- <file>` with zero output.

### Branch Name
feature/FP-332-table-scroll-phones

### Commit Message
FP-332: event types and tasks tables scroll sideways on phones

### Pull Request Description
Plain GitHub markdown. Map the change to each acceptance criterion:
- AC1 Event Types and Tasks tables: every column reachable by swiping sideways on a phone in portrait.
- AC2 Desktop look unchanged (only wrapper overflow, nowrap cells and md: padding).
- AC3 No change to data, access or behavior; no migration.
- AC4 Dark mode classes unchanged.
List deviations from this DIP with reasons. State exactly what was NOT tested (phone, Safari, Android, dark mode, the hosted database). Manual steps for Joseph (iPhone, portrait, Admin, on preview.flockpulse.ca after Vercel is Ready):
1. Event Types: swipe the table sideways; "Events using" and Archive/Restore are reachable. Tap a name; edit mode shows Save and Cancel, reachable.
2. Tasks: swipe sideways; Status and Archive/Restore are reachable. Edit a task; the inputs, checkboxes, Save and Cancel are usable.
3. Landscape and a laptop window: same look as before.
4. Dark mode if possible.
5. Spot check Groups and Roles: unchanged.

### Jira Linkage
- PDEEpicID: not re-checked by Atlas this session (FP-326/FP-331 sit under FP-170 Launch Readiness, assumed the same). CC: use the epic shown on FP-332.
- PDEStoryID: FP-332

### Stop Point
Save this DIP verbatim to documentation/dips/DIP-FP-332.md as your FIRST action, before any code, and do not append executor notes or anything else to that file afterwards. Executor observations (deviations, omissions, assumptions) go only in the PR description. Branch off current dev; open the PR with `gh pr create --base dev` and quote the base in your report. Do NOT stack on any other branch. Do not merge. Do not touch the database. The shared folder rule applies: Joseph will not run git or deploy commands in this folder until you report.
Report with the full git diff of every changed file (nothing elided), not a summary.
