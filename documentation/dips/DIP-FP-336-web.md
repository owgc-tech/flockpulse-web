# DIP — FP-336 (Web): read-only "My Attendance" endpoint (the caller's own attendance, last 12 months)

THIS IS A NEW DIP. It is the first and only version of this DIP.

### Not covered — deliberately excluded
- **The mobile half** (the "Check-In | My Attendance" switcher on the Check-In tab). It gets its own DIP after this web part is merged and deployed.
- **Any web screen.** This story adds an API route only. No admin page, no member page on web.
- **Any write or edit action** on attendance history.
- **The Leader's typed note** (`attendance.leader_note`), the member's own reason, feedback and star rating, and **who** recorded a row (`attendance.confirmed_by`). None of these is read or returned (Jira FP-336 comment 10858).
- **Admin person search, training progress view, anonymity changes.** Separate stories.
- **FP-324** (what a "Yes" that no Leader confirmed before lock should count as). Still undecided. This endpoint only reports that state as "not confirmed"; it does not change any report.
- **FP-337** (Leader note text in the audit log). Not touched.
- **Migrations.** None. Read-only code over existing tables.

### Story Summary
A member has no way to see their own official attendance. After FP-334 a Leader or Admin can record attendance for a member, so the member needs to see what was recorded for them. This DIP adds `GET /api/attendance/mine`: it returns the caller's own attendance outcomes for events of the last 12 months, newest first, with a status and a code for how it was recorded. Tenant and member come from the token only. The phone (next DIP) turns the codes into words. The rows follow the same rules as the coordinator's attendance reports (FP-323), so a member's page and the report agree.

### Repo Target
Web (`owgc-tech/flockpulse-web`, Next.js App Router). The mobile app will call this route; the mobile DIP depends on this being merged and deployed to `dev` (preview) and to `main` (production) before phones get the update.

### Grounding Check
Read in this session on `origin/dev` at `1a9fb0c`. **Re-verify each item before writing code; if any is wrong, say so in the PR description and follow the code.**

1. **Jira FP-336** (epic FP-18), read with all three comments: 10858 (defaults: no Leader reason shown; only "recorded by your Leader" / "confirmed by your Leader" / "you reported", never a name; last 12 months), 10875 (placement: Check-In tab switcher; newest first), 10876 (title and description corrected). Acceptance criterion for web: "Web endpoint returns only the caller's own attendance; another member's rows are never returned."
2. **Tables** (`supabase/migrations/20260629000008_self_reports_and_attendance.sql`):
   - `attendance`: `tenant_id, event_id, member_id, attendance_status ('ATTENDED'|'DID_NOT_ATTEND'), self_report_id, confirmed_by, confirmed_at, confirmation_type, leader_note, version`. Unique on `(tenant_id, event_id, member_id)`. `confirmation_type` set widened by `20261229000097_leader_on_behalf_attendance.sql` line 36 to `leader_confirm | leader_reject | no_self_report_auto | admin_override | leader_on_behalf`.
   - `member_attendance_reports`: `self_report_status ('SELF_REPORTED_YES'|'SELF_REPORTED_NO')`, `confirmation_status ('PENDING_CONFIRMATION'|'CONFIRMED'|'REJECTED'|'NOT_REQUIRED')`, `reason`. Unique on `(tenant_id, event_id, member_id)`.
   - `event_attendees`: `id, tenant_id, event_id, member_id` (`20260629000002_create_events_and_schedules.sql` line 31).
3. **How each `confirmation_type` is written** (this decides the "how recorded" code):
   - `no_self_report_auto`: written only by `submit_self_report_no()` when the **member reports "No"** (same migration, lines ~165–203; check constraint requires `self_report_id`). It does **not** mean "never reported". → "you reported".
   - `leader_confirm` / `leader_reject`: `resolve_leader_confirmation()` when a Leader confirms or rejects a "Yes" self-report (`20260629000010...`, latest body in `20260707000026_talk_completions_and_atomic_writes.sql` section 5). → "confirmed by your Leader".
   - `leader_on_behalf`: `record_attendance_on_behalf()` (097), Leader for members they lead or Admin tier for anyone, member had no self-report. → "recorded by your Leader".
   - `admin_override`: `admin_override_attendance()` (latest body `20260707000026` section 6), Admin only via `POST /api/attendance/override`, upserts the row and sets `confirmation_type = 'admin_override'`. → "recorded by an Admin" (new wording; see the PR description item for Joseph).
4. **Never reported by lock** (FP-323): nothing is stored. `src/features/reports/derivedAbsence.ts` `deriveSlotAttendance()` derives `DID_NOT_ATTEND` when the event is LOCKED, there is no attendance row, no self-report, and the member is active. `getEligibleAttendanceRows()` in `src/features/reports/report.repository.ts` (~line 400) applies it to `event_attendees` slots on events whose effective status is `COMPLETED` or `LOCKED`; a "Yes" waiting for a Leader stays pending and is excluded from the percentages. Reuse `deriveSlotAttendance()` (pure, no imports) rather than re-writing the rule.
5. **Effective status**: `get_event_effective_status()` (`20260629000009_derive_event_state.sql` line 44): DRAFT/CANCELLED pass through; else SCHEDULED / ACTIVE / COMPLETED (until `end_datetime + tenants.attendance_window_hours`) / LOCKED. Bulk wrapper `get_events_effective_statuses(p_tenant_id, p_event_ids)` (`20260717000043...`), service_role only, one round trip; used by `attachEffectiveStatusBulk` in `src/features/events/service.ts` (~line 579, not exported) and by `getEligibleAttendanceRows`.
6. **Announcement events**: identified by the tenant's `event_types` row with `system_key = 'ANNOUNCEMENT'` (pattern in `getPendingSelfReports`, `src/features/self-reports/self-report.repository.ts` ~line 154). They use acknowledgements, not attendance. Exclude them.
7. **Member-facing route pattern**: `app/api/self-reports/pending/route.ts` — `withAuth(req, async (_, ctx) => ...)`, no `requireRole`, returns `NextResponse.json({ data: items })`, uses `ctx.tenantId` and `ctx.memberId` from `withAuth` (`src/lib/auth/middleware.ts` lines ~115–175: requires an `Authorization: Bearer` header, else `401 AUTH_REQUIRED`; tenant from `app_metadata.tenant_id`; member looked up by user and tenant).
8. **Billing gate**: `withAuth` runs `billingGate`; `decideGate()` (`src/features/billing/billing.state.ts` line 99) allows read methods in READ_ONLY and blocks everything in LOCKED. A GET route therefore works in FULL, GRACE and READ_ONLY. No change needed.
9. **Paging**: the API caps one response at 1000 rows (`supabase/config.toml` `max_rows`, noted in `getEligibleAttendanceRows`). Long `.in()` lists are chunked by 200 there. Follow the same approach.
10. **Feature folder pattern**: `src/features/attendance-on-behalf/` has `*.helpers.ts` (pure), `*.repository.ts`, `*.service.ts`, `*.types.ts`. Follow it.
11. **No prior work**: `documentation/dips/DIP-FP-336*.md` does not exist; no route under `app/api/attendance/mine`. Latest migration is `20261229000098_feedback_switch.sql`; this DIP adds none.
12. **Test script pattern**: `scripts/test-fp334-on-behalf.ts` sets the local Supabase URL and demo keys, then calls `assertLocalDb()` from `scripts/lib/assert-local-db.ts` (FP-263) before any connection.

**Invariant check.** Read-only; no write path. Official attendance stays the only source of `ATTENDED`. A pending "Yes" is never shown as attended. Tenant and member come from the token only (the route takes **no** query parameters or body). Data is read with the service role, so the scoping is done in code: every query filters on `tenant_id = ctx.tenantId` and `member_id = ctx.memberId`. No new table, function, error code or 204: the response is always the JSON envelope. Naming rule respected (no `/attendance/self-report`, no `self_reported_status` field).

### Implementation Plan
1. Read `node_modules/next/dist/docs/` for route handlers before writing the route (AGENTS.md: this Next.js version has breaking changes). Mirror the existing `app/api/self-reports/pending/route.ts`.
2. **Types** — `src/features/my-attendance/my-attendance.types.ts`:
   ```ts
   export type MyAttendanceStatus = 'ATTENDED' | 'DID_NOT_ATTEND' | 'PENDING_CONFIRMATION' | 'NOT_CONFIRMED';
   export type MyAttendanceSource = 'LEADER_CONFIRMED' | 'LEADER_RECORDED' | 'SELF_REPORTED' | 'ADMIN_RECORDED' | 'NO_REPORT';
   export interface MyAttendanceItem {
     event_id: string;
     event_name: string;
     start_datetime: string;   // ISO, as stored
     end_datetime: string;     // ISO, as stored
     status: MyAttendanceStatus;
     source: MyAttendanceSource | null;
   }
   ```
   These six keys are the whole item. Nothing else is returned.
3. **Pure helpers** — `src/features/my-attendance/my-attendance.helpers.ts` (no server imports; may import `deriveSlotAttendance` from `src/features/reports/derivedAbsence.ts`, which has no imports):
   - `MY_ATTENDANCE_MONTHS = 12` and `windowStart(now: Date): Date` = the same calendar date and time one year earlier (UTC).
   - `sourceForConfirmationType(type: string | null): MyAttendanceSource | null`: `leader_confirm`, `leader_reject` → `LEADER_CONFIRMED`; `leader_on_behalf` → `LEADER_RECORDED`; `no_self_report_auto` → `SELF_REPORTED`; `admin_override` → `ADMIN_RECORDED`; anything else → `null`.
   - `deriveMyAttendanceItem(input)` with input `{ effectiveStatus: string; attendance: { attendance_status; confirmation_type } | null; selfReport: { self_report_status; confirmation_status } | null }` returning `{ status, source } | null`:
     - effective status not `COMPLETED` and not `LOCKED` → `null` (excluded: DRAFT, CANCELLED, SCHEDULED, ACTIVE).
     - attendance row present → `{ status: attendance_status, source: sourceForConfirmationType(confirmation_type) }`.
     - no attendance row, self-report present (it can only be a "Yes": a "No" always has an attendance row) → `LOCKED` gives `{ status: 'NOT_CONFIRMED', source: 'SELF_REPORTED' }`; `COMPLETED` gives `{ status: 'PENDING_CONFIRMATION', source: 'SELF_REPORTED' }`.
     - no attendance row, no self-report → call `deriveSlotAttendance({ recorded: null, isLocked: effectiveStatus === 'LOCKED', hasSelfReport: false, isActiveMember: true })`; derived `DID_NOT_ATTEND` gives `{ status: 'DID_NOT_ATTEND', source: 'NO_REPORT' }`; otherwise `null` (COMPLETED, still open, nothing reported: it is already on the Check-In view).
     - The caller is always an active member (they are signed in), so `isActiveMember: true` is correct here; say so in a code comment.
   - `sortNewestFirst` already exists in `src/features/reports/absenceReasons.ts` (by `start_datetime` desc, ties by event name). Reuse it, or copy the comparator if importing that file pulls anything server-side (it has no imports today).
4. **Repository** — `src/features/my-attendance/my-attendance.repository.ts`, `listMyAttendance(tenantId, memberId, now = new Date()): Promise<MyAttendanceItem[]>`, service-role client like the other repositories. A constant number of queries per 200 events; no per-event RPC:
   1. `event_attendees` → `event_id` where `tenant_id = tenantId` and `member_id = memberId`, paged by 1000 ordered by `id`.
   2. `events` → `id, name, start_datetime, end_datetime, event_type_id` where `tenant_id = tenantId`, `id in (chunk of 200)`, `start_datetime >= windowStart(now)`, `start_datetime <= now`.
   3. `event_types` → `id` where `tenant_id = tenantId` and `system_key = 'ANNOUNCEMENT'` (`maybeSingle`); drop those events.
   4. `get_events_effective_statuses(p_tenant_id = tenantId, p_event_ids = chunk)`.
   5. `attendance` → **only** `event_id, attendance_status, confirmation_type` where `tenant_id = tenantId`, `member_id = memberId`, `event_id in (chunk)`.
   6. `member_attendance_reports` → **only** `event_id, self_report_status, confirmation_status` where `tenant_id = tenantId`, `member_id = memberId`, `event_id in (chunk)`.
   7. Build items with `deriveMyAttendanceItem`, drop `null`, sort newest first.
   - Never select `leader_note`, `confirmed_by`, `reason`, `feedback`, `star_rating`, `self_report_id` or any other member's rows. The base set is the member's own `event_attendees` rows, the same base the coordinator's reports use (FP-323), so the two agree.
   - Throw on any Supabase error (the route's normal 500 path), as the other repositories do.
5. **Service** — `src/features/my-attendance/my-attendance.service.ts`: a thin `getMyAttendance(tenantId, memberId)` that calls the repository (keeps the feature shape of the other folders).
6. **Route** — `app/api/attendance/mine/route.ts`: `GET` only, `withAuth`, no `requireRole` (every role, Member and up), no query parameters read, returns `NextResponse.json({ data: items })` with status 200. An empty history is `{ data: [] }`, never 204.
7. **Test script** — `scripts/test-fp336-my-attendance.ts` (force-add it; `scripts/` is gitignored). Pure part (no database): every branch of `deriveMyAttendanceItem` and `sourceForConfirmationType`, `windowStart`. Database part (local only, `assertLocalDb()` first, after `supabase db reset`), seeding one tenant with member A and member B plus a second tenant, covering at least:
   - A: attended (leader_confirm), did not attend after Leader rejected a Yes (leader_reject), Leader recorded on behalf (leader_on_behalf), A reported No (no_self_report_auto), Admin override (admin_override) → correct status and source each.
   - A: "Yes" on a COMPLETED event → `PENDING_CONFIRMATION`; "Yes" on a LOCKED event with no attendance row → `NOT_CONFIRMED`.
   - A: expected on a LOCKED event, nothing reported → `DID_NOT_ATTEND` / `NO_REPORT`; expected on a COMPLETED event, nothing reported → not in the list.
   - Excluded: an event that started 13 months ago, a CANCELLED event, a future event, an Announcement event, member B's rows on the same events, an event of the other tenant.
   - Order: newest first.
   - Privacy: plant `leader_note = 'FP336-SECRET-NOTE'` and a self-report reason `'FP336-SECRET-REASON'`; `JSON.stringify(result)` must contain neither, and every item's keys must be exactly the six in step 2.
   - Set event times relative to `now` and use the tenant's `attendance_window_hours` to make COMPLETED vs LOCKED events; do not depend on the clock beyond that.
8. Run `npm run typecheck` and the new script. **Do not run `npm run build` or `npm run dev`**: Next.js loads `.env.local`, which points at a hosted database (FP-263). If you need to see the route work, use `npm run dev:local` only.

### Files to Create/Modify
- Create `app/api/attendance/mine/route.ts`
- Create `src/features/my-attendance/my-attendance.types.ts`
- Create `src/features/my-attendance/my-attendance.helpers.ts`
- Create `src/features/my-attendance/my-attendance.repository.ts`
- Create `src/features/my-attendance/my-attendance.service.ts`
- Create `scripts/test-fp336-my-attendance.ts` (force-added)
- Create `documentation/dips/DIP-FP-336-web.md` (this DIP, verbatim, first action)
- Must stay untouched (show zero diff): `src/features/reports/derivedAbsence.ts`, `src/features/reports/absenceReasons.ts`, `src/features/reports/report.repository.ts`, `src/lib/auth/middleware.ts`, everything under `supabase/`.

### Migration Files
None.

### Branch Name
feature/FP-336-my-attendance-web

### Commit Message
FP-336: add read-only endpoint for a member's own attendance (web)

### Pull Request Description
Plain GitHub markdown. Include:
- **What it does:** `GET /api/attendance/mine` returns the caller's own attendance for the last 12 months, newest first, as `{ data: MyAttendanceItem[] }`. Tenant and member come from the token; the route reads no parameters.
- **Acceptance criterion (web):** "returns only the caller's own attendance" → show the queries filter on `ctx.tenantId` and `ctx.memberId`, and the test cases for member B and the other tenant.
- **Rows and codes** (a table):

  | Situation | status | source | Phone wording (for the mobile DIP) |
  |---|---|---|---|
  | Leader confirmed a Yes | ATTENDED | LEADER_CONFIRMED | Attended · confirmed by your Leader |
  | Leader rejected a Yes | DID_NOT_ATTEND | LEADER_CONFIRMED | Did not attend · confirmed by your Leader |
  | Leader or Admin recorded for the member (FP-334) | either | LEADER_RECORDED | … · recorded by your Leader |
  | Member reported No | DID_NOT_ATTEND | SELF_REPORTED | Did not attend · you reported |
  | Admin override | either | ADMIN_RECORDED | … · recorded by an Admin |
  | Yes, window still open | PENDING_CONFIRMATION | SELF_REPORTED | Waiting for your Leader to confirm |
  | Yes, window closed, never confirmed | NOT_CONFIRMED | SELF_REPORTED | Not confirmed by your Leader |
  | Expected, window closed, never reported | DID_NOT_ATTEND | NO_REPORT | Did not attend · no report was made |
  | Expected, window still open, nothing yet | (not listed: it is on the Check-In view) | | |

- **Not returned:** the Leader's note, the member's reason, feedback, rating, who recorded it.
- **Deviations from the DIP**, each with the reason.
- **Not tested:** the hosted database, a phone, a real signed-in HTTP call on preview (unless you ran one on `dev:local`), concurrency, BILLING READ_ONLY/LOCKED states.
- **Manual check for Joseph after merge to `dev`** (preview): `withAuth` needs a `Bearer` token, so a browser visit to `https://preview.flockpulse.ca/api/attendance/mine` should answer `401` with `AUTH_REQUIRED` (not `404`). That only proves the route is deployed. The real check, signed in on a phone, comes with the mobile DIP.

### Jira Linkage
- PDEEpicID: FP-18
- PDEStoryID: FP-336

### Stop Point
Save this DIP verbatim to `documentation/dips/DIP-FP-336-web.md` and do not append executor notes, observations, or any other content to that file after the initial save. Executor observations belong exclusively in the PR description. Branch off current `dev` and open the PR with `gh pr create --base dev`; quote the base in your report and do NOT stack it on any other branch. Do not apply any migration to a remote database and do not merge: Joseph applies migrations after review, tests, and merges manually. Include full diffs for every file in your completion report, not a summary. Joseph will not run git commands or deploy scripts in this folder while you work.
