### DIP — FP-335 (Web): Feedback on/off switch for the community and for each event

### Not covered — deliberately excluded
- **The mobile half** (hide the rating and comment fields on the Check-In card when feedback is off; handle a stale card). It is a separate DIP, sent after this one is merged and deployed. This DIP only adds the field the phone will read.
- **Deleting or changing collected feedback.** Nothing is deleted. `event_feedback` is not touched, and `insert_self_report_yes_with_audit` is NOT replaced.
- **Changing who may create or edit events.** Unchanged. This DIP only adds who may change the feedback switch (see D).
- **Announcement events.** They have no feedback; no switch is shown for them.
- **FP-336, FP-337, FP-330** and any other ticket.
- No change to `update_event_with_audit`, `insert_event_with_audit` or `create_event_series_with_audit` (see Grounding Check, item 6).

### Story Summary
An Admin can switch feedback off for the whole community. When the community switch is ON, each event has its own switch that decides whether that event asks for feedback. The event switch is controlled by the event's owner (Leader or Admin tier alike); Admin tier may also change any event's switch. The effective setting for an event is: community ON and event ON. Existing communities and events stay ON, so nothing changes until an Admin turns something off. Turning the community off applies at once to every event that has not been reported on yet; event values are kept, so turning the community back on restores them. The server refuses a rating or comment for an event whose effective setting is off, the pending self-report list tells the phone whether to show the fields, and the Board hides the rating card for events with feedback off. Feedback already collected is never deleted. This follows Joseph's decisions in FP-335 comments (the seven defaults confirmed 2026-12-29, "335 - default").

### Repo Target
**Web (Next.js)**, repo `owgc-tech/flockpulse-web`. This DIP adds a database migration, so it has an ordering rule: the migration must be applied BEFORE the PR is merged (the new code selects the new columns and calls the new functions). The mobile DIP depends on this one being merged and deployed.

### Grounding Check
Everything below was READ in `origin/dev` (3d7553f) on 2026-12-29 unless marked NOT VERIFIED. **Re-verify each point first. If any is wrong, stop and report before coding.**

1. **Tenant settings.** `src/features/tenant/service.ts`: `getTenantSettings()` selects a fixed column list from `tenants` and `updateTenantSettings()` builds a patch with a plain `.update()` and NO audit entry. `app/api/tenant/settings/route.ts`: GET is open to every role; `shapeTenantSettingsForViewer()` (`settingsShape.ts`, FP-293) returns only 5 fields to non-Admin tiers (fail-closed) and everything to Admin tier. PATCH uses `requireRole('ADMIN')` (Admin tier passes by rank), reads fixed body keys, and `updateTenantSettings` throws `NO_FIELDS` when the patch is empty. The form is `app/admin/(shell)/community/CommunitySettingsForm.tsx` (599 lines), page `community/page.tsx`.
2. **Where feedback is written.** `self-report.service.ts` `submitSelfReport()`: the NO path already refuses feedback/star_rating with `VALIDATION_ERROR`; the YES path validates length (1000) and rating (1 to 5), then calls `insertSelfReportYes()` which calls the RPC `insert_self_report_yes_with_audit` (latest definition: `20261120000088_anonymous_event_feedback.sql`). That function inserts into `event_feedback` only when a rating or comment was sent.
3. **Pending list.** `self-report.repository.ts` `getPendingSelfReports()` selects `events` with `id, name, status, start_datetime, end_datetime, location_name, event_type_id` and builds `PendingSelfReportRow` objects (kind `self_report` or `announcement`). Type in `self-report.types.ts`.
4. **Board rating card.** `src/features/reports/report.repository.ts` `getDashboardStats` builds `{ attendance, rsvp, rating }` (Card 3 reads `event_feedback`); `DashboardStatsResult.rating` is already OPTIONAL in the type, because Announcement events return no `rating`. Route `app/api/reports/dashboard/stats/route.ts` passes the result through. This is the only consumer of `event_feedback` besides the repository for hide/unhide (`event-feedback.repository.ts`).
5. **Events.** `src/features/events/service.ts`: `createEvent()` calls RPC `insert_event_with_audit`, then (when an actor is known) a follow-up `UPDATE events` for `created_by_member_id`/`owner_member_id` (an existing precedent for setting a column after the RPC). `updateEvent()` calls RPC `update_event_with_audit` with a `p_patch`. `getEventById()` has a fixed `select(...)` list (includes `guests_allowed`). Series: `event-series.service.ts` `createEventSeries()` (RPC `create_event_series_with_audit`, returns `{ series_id, event_ids }`) and `convertEventToSeries()`. The form is `app/admin/(shell)/events/EventForm.tsx` (908 lines; `guestsAllowed` state at line ~118, sent at ~470).
6. **Why new functions instead of replacing the event functions.** `update_event_with_audit` (latest: `20260810000069_remove_location_url.sql`) is long, bumps `events.version`, and writes the whole row to the audit log. Adding a column there means replacing three large functions (insert, update, series) and would also flag the event as "recently modified" for members. A small separate function avoids both. `src/features/events/modifiedFields.ts` documents that every function that bumps `events.version` is checked by a test; the new functions must NOT bump `version` (a feedback switch is not event content).
7. **Latest migration** is `20261229000097_leader_on_behalf_attendance.sql`; confirm the next free number (expected `20261229000098`).
8. **NOT VERIFIED (verify first, report in the PR description):**
   a. The exact signature of `write_audit_log` and any CHECK constraint on `audit_logs.entity_type` and `audit_logs.action` (new values `tenant` and `feedback_setting` may need an idempotent extension of such a constraint).
   b. Any BEFORE UPDATE trigger on `events` or `tenants` that could interfere (for example a guard against updating locked events, or a version or updated_at trigger).
   c. How `convertEventToSeries` and `create_event_series_with_audit` set fields on the sibling events (the new events must take the source event's `feedback_enabled`, which is a column default of true unless set).
   d. How `EventForm.tsx` treats series scope for `guestsAllowed` (line ~467 comment) and how it gets tenant data; mirror `guestsAllowed` exactly for scope.
   e. How `AuditLogBrowser.tsx` lists entity types and actions.
   f. That `events.owner_member_id` is set when an event is created (it is set by the follow-up update in `createEvent`), and how `updateEvent` decides today who may edit an event. Do not change those edit rules; only add the feedback-switch rule in D.
9. **Invariant rules.** No conflict. Tenant and actor come from the token only. Feedback anonymity (FP-257) is unchanged: no member data is added anywhere. Audit entries hold ids and booleans only. No table is added, so the same-tenant trigger rule does not apply, but the new functions must verify every id belongs to the given tenant (see below). New functions are closed to PUBLIC, anon and authenticated, and granted to `service_role` only (API-only access, FP-228).
10. **Canonical codes used:** `VALIDATION_ERROR` (400 on the API, matching existing routes), `FORBIDDEN_SCOPE` (403), `NOT_FOUND` (404). Check Engineering Spec section 6 and do not invent a new code.

### Implementation Plan
**A. Migration** `supabase/migrations/20261229000098_feedback_switch.sql` (idempotent, written to disk, validated locally, never applied remotely by Claude Code):
1. `ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS feedback_enabled BOOLEAN NOT NULL DEFAULT true;` and the same for `public.events`.
2. Function `public.set_tenant_feedback_enabled(p_tenant_id UUID, p_enabled BOOLEAN, p_actor_member_id UUID) RETURNS BOOLEAN` (SECURITY DEFINER, `SET search_path = public, pg_catalog`): lock the tenant row (`FOR UPDATE`); if the tenant does not exist raise `NOT_FOUND_IN_TENANT`; if the value is unchanged return false; otherwise update and write one audit entry through `write_audit_log` with entity `tenant`, action `feedback_setting`, before and after payloads containing ONLY `{"feedback_enabled": <bool>}`; return true.
3. Function `public.set_events_feedback_enabled(p_tenant_id UUID, p_event_ids UUID[], p_enabled BOOLEAN, p_actor_member_id UUID) RETURNS INTEGER` (same attributes): every id must belong to `p_tenant_id`, otherwise raise `NOT_FOUND_IN_TENANT` for the whole call; lock the rows in id order; update only the rows whose value differs; do NOT touch `version` or `updated_at`; write one audit entry per changed event (entity `event`, action `feedback_setting`, payloads containing only `{"feedback_enabled": <bool>}`); return the number of rows changed. Empty array returns 0.
4. `REVOKE EXECUTE ... FROM PUBLIC, anon, authenticated; GRANT EXECUTE ... TO service_role;` on both functions. Extend any audit CHECK constraint only if item 8a shows one exists, idempotently.
5. Ordering: purely additive for old code (old code ignores the columns), but the new code needs the columns and functions, so **apply BEFORE merge**. Provide Joseph with a verification query in the PR description: both columns exist (`information_schema.columns`), both functions exist (`pg_proc`).

**B. Pure helper (testable):** `src/features/event-feedback/feedbackSetting.ts`: `isFeedbackEnabled(communityEnabled: boolean, eventEnabled: boolean): boolean` (both must be true) and `FEEDBACK_OFF_MESSAGE = 'Feedback is turned off for this event.'`. A missing or null value counts as enabled (older rows, defensive).

**C. Community setting (Admin only):**
- `getTenantSettings`: add `feedback_enabled` to the select and the return type (Admin tier receives it through the existing shape; leave `settingsShape.ts` unchanged so non-Admin roles still get only the 5 public fields).
- `PATCH /api/tenant/settings` accepts `feedbackEnabled` (strict boolean, otherwise `VALIDATION_ERROR`). Run the existing validation and `updateTenantSettings` only when other fields are present; call `set_tenant_feedback_enabled` (new repository function, with `ctx.memberId` as actor) when `feedbackEnabled` is present; a body with only `feedbackEnabled` must work (do not hit `NO_FIELDS`). Return the settings including `feedback_enabled`.
- `CommunitySettingsForm.tsx`: one checkbox "Ask members for feedback after events". Help text: "When off, no event asks for feedback. Each event's own setting is kept and comes back when you turn this on again." Follow the form's existing patterns for state, save and errors.

**D. Event setting (controlled by the event owner; Admin tier may also change it):**
- Who may change the event switch: the OWNER of the event (`events.owner_member_id` equals the caller's member id), whatever the owner's role (Leader or Admin tier); and Admin tier for any event. Anyone else gets `FORBIDDEN_SCOPE` (403) before any write. The COMMUNITY switch stays Admin only.
- `getEventById` select: add `feedback_enabled`; add `feedback_enabled: boolean` to `EventDetailRow` only (not the list rows).
- `createEvent` and `updateEvent` accept `feedbackEnabled?: boolean`. If it is provided and the caller is neither the owner nor Admin tier, throw `FORBIDDEN_SCOPE` (403) before any write (on update, check the owner on the loaded event, tenant from the token). On create the creator is the owner. After the existing RPC succeeds (and, on create, after the owner has been set), call `set_events_feedback_enabled([eventId], value, actor)` only when needed (create: only when `false`; update: when provided). Known limit, document in the PR: this is a second call after the event is saved; if it fails the event exists with its previous setting and the API returns an error the Admin can retry.
- Series: `createEventSeries` and `convertEventToSeries` accept `feedbackEnabled`; when `false` (the creator is the owner), call `set_events_feedback_enabled` once with all new event ids. Convert: new siblings must inherit the SOURCE event's value (item 8c).
- Routes for events, series and convert pass the new field through and pass the caller role. Announcement-type events ignore the field (never stored as false).
- `EventForm.tsx`: a checkbox "Ask for feedback after this event" shown ONLY when the community setting is ON, the caller is the owner of the event or Admin tier, and the event type is not Announcement. Default ON for a new event (the caller is the owner). Scope for series exactly as `guestsAllowed` (item 8d). Get the community value the same way the form already gets tenant data (item 8d); if it needs a new fetch, use `GET /api/tenant/settings`.

**E. Members' side (server):**
- `getPendingSelfReports`: select `events.feedback_enabled` and the tenant's `feedback_enabled` once; add `feedback_enabled: boolean` (the EFFECTIVE value) to each `self_report` row; announcement rows carry `false`. Update `PendingSelfReportRow` in `self-report.types.ts`. Additive: older phones ignore it, and the phone will treat a missing value as true.
- `submitSelfReport` YES path: after the existing validation and before the insert, if `feedback` or `starRating` is provided and the effective setting for that event is off, throw `VALIDATION_ERROR` with message `FEEDBACK_OFF_MESSAGE`. A Yes report with no rating and no comment still works when feedback is off. Do not change the NO path.

**F. Board:** in `getDashboardStats`, for a normal (non-Announcement) event whose effective setting is off, omit the `rating` key entirely (same shape as Announcement events). The stored feedback stays in the database and returns to the Board if feedback is turned back on. Do not change the hide/unhide logic.

**G. Audit browser:** `AuditLogBrowser.tsx`: add `feedback_setting` to the action options, and `tenant` to the entity options if it lists entities (item 8e).

**H. Tests:** `scripts/test-fp335-feedback-switch.ts` (follows `scripts/lib/assert-local-db.ts`; needs the local Supabase stack). Cover at least: defaults are true; the migration applies twice with no error; effective-setting matrix (community on/off x event on/off) for the pending list value, for a Yes report with a rating, and for a Yes report without one; the NO path unchanged; community OFF then ON restores a per-event OFF; the Board omits `rating` when off and returns it (with old feedback) when on again; the two functions: unchanged value writes no audit entry, a cross-tenant event id is refused for the whole call, `version` is not bumped, audit payloads contain only the boolean, privileges (service role only); event switch permission: owner who is a Leader is allowed, a Leader who is not the owner gets `FORBIDDEN_SCOPE`, Admin tier who is not the owner is allowed, owner who is Admin tier is allowed; community switch by a non-Admin gets `FORBIDDEN_SCOPE`; `GET /api/tenant/settings` for a non-Admin still returns only the 5 public fields; a series created with feedback off has every event off. Put the pure helper checks in the same script (no database needed for those). Re-run the existing scripts that touch these areas (`scripts/test-fp293*`, the FP-333 and FP-334 web scripts, and `scripts/test-fp222-adj1-what-changed.ts`) and report results.

### Files to Create/Modify
Create:
- `supabase/migrations/20261229000098_feedback_switch.sql` (confirm the next free number)
- `src/features/event-feedback/feedbackSetting.ts`
- `scripts/test-fp335-feedback-switch.ts` (gitignored folder: force-add)
- `documentation/dips/DIP-FP-335-web.md` (verbatim DIP, saved FIRST)

Modify:
- `src/features/tenant/service.ts`, `app/api/tenant/settings/route.ts`, `app/admin/(shell)/community/CommunitySettingsForm.tsx` (and `community/page.tsx` only if it must pass the new value)
- `src/features/events/service.ts`, `src/features/events/event-series.service.ts`, `src/features/events/event.types.ts`, the event, series and convert routes under `app/api/events/**`, and `app/admin/(shell)/events/EventForm.tsx` (and the new/edit pages only if they must pass the community value)
- `src/features/event-feedback/event-feedback.repository.ts` (new repository functions for the two RPCs) or a new file next to it
- `src/features/self-reports/self-report.repository.ts`, `self-report.service.ts`, `self-report.types.ts`
- `src/features/reports/report.repository.ts` (Board rating card only)
- `app/admin/(shell)/audit-logs/AuditLogBrowser.tsx`

Must stay untouched (show `git diff dev [branch] -- [file]` with zero output): `src/features/tenant/settingsShape.ts`, `src/features/events/modifiedFields.ts`, every existing migration file, `package.json`, `package-lock.json`, `app/api/self-reports/route.ts`, `app/api/reports/dashboard/stats/route.ts`, the FP-333 and FP-334 files not listed above.

### Migration Files (if applicable)
`supabase/migrations/20261229000098_feedback_switch.sql`, as described in step A. Written to disk, validated locally (`supabase start`, `supabase db reset`, then apply it a second time to prove it is idempotent), NEVER applied to the remote project by Claude Code. Joseph applies it in the Supabase SQL Editor on `fpdb-dev` and later on `fpdb-prod`, after review. The PR description must include the verification query.

### Branch Name
feature/FP-335-feedback-switch-web

### Commit Message
FP-335: feedback on/off switch for the community and per event (web)

### Pull Request Description
Plain GitHub markdown, no widgets. Map behavior to each acceptance criterion:
1. **AC1** Admin tier can change the community switch. The event owner (Leader or Admin tier) and Admin tier can change an event's switch; everyone else gets 403 `FORBIDDEN_SCOPE`.
2. **AC2** Community OFF: no event shows rating or comment; the pending list says `feedback_enabled: false`; a Yes report with a rating or comment is refused.
3. **AC3** Community ON and one event OFF: only that event is affected.
4. **AC4** Existing feedback is untouched; the Board rating card is hidden while off and returns when on.
5. **AC5** Migration is additive; tenant comes from the token; audit entries hold ids and booleans only.

State exactly what was NOT tested (hosted database, browser, device, concurrency). List every deviation from this DIP with the reason, including the answers to the NOT VERIFIED items (8a to 8e). Include the verification query for Joseph and the manual steps: (1) apply the migration on `fpdb-dev`, run the check query; (2) Admin > Community: switch feedback off, save, reload (it stays off); (3) create an event with the community on and the event switch off; (4) on the phone the Check-In card for that event is unchanged for now (the phone half is a separate DIP), so check the web side only: Audit log shows the `feedback_setting` entries; (5) turn the community back on and confirm the event switch comes back as it was.

### Jira Linkage
- PDEEpicID: none set on FP-335. Suggested FP-18 (EPIC-5 Self-Report). Joseph to confirm.
- PDEStoryID: FP-335

### Stop Point
Save this DIP verbatim to documentation/dips/DIP-FP-335-web.md and do not append executor notes, observations, or any other content to that file after the initial save. Executor observations belong exclusively in the PR description. Branch off current dev and open the PR with gh pr create --base dev; quote the base in your report and do NOT stack it on any other branch. Do not apply any migration to a remote database and do not merge: Joseph applies migrations after review, tests, and merges manually. Do not run git commands or deploy scripts in this folder beyond what this task needs, and tell Joseph to wait for your report.

Include full diffs for every file in your completion report per Section 5, rule 13, not a summary.
