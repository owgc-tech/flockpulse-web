# DIP — FP-333 (Web): Admin can hide and unhide a feedback comment

THIS IS A NEW DIP. It does not replace any earlier DIP.

### Not covered — deliberately excluded
- The phone screens (Hide / Unhide buttons on the Dashboard feedback card): the mobile DIP, sent only after this PR is merged and the migration is applied.
- The anonymity change (named feedback): Joseph is deciding it with Harvey and LegalShield. Nothing here adds an author to feedback.
- FP-334 (Leader records attendance) and FP-335 (feedback on/off). Do not touch the self-report write path or insert_self_report_yes_with_audit().
- A web admin screen for hiding. This DIP is the server half only.
- Hide reasons and notifications to anyone.

### Story Summary
Joseph, 2026-12-29: only Admin tier can hide and unhide a post-event feedback comment ("hide", not "take down"). A hidden comment's text is not shown to Leaders or members; the star rating still counts in the Board numbers. Feedback stays anonymous exactly as FP-257 made it: no author is stored or shown. Today no comment can be pointed at, because the Board query never selects the comment id. This DIP adds a hide flag, an Admin-tier endpoint, and an Admin-tier-only view of comment ids.

### Repo Target
Web (owgc-tech/flockpulse-web). One additive migration, one new route, and a change to the Board query. The mobile half comes later and depends on this being deployed.

### Grounding Check
Read by Atlas on dev 99d54d9. Re-verify every item first; if one does not match, stop and report.
- `event_feedback` was created in supabase/migrations/20261120000088_anonymous_event_feedback.sql: columns id (UUID, gen_random_uuid), tenant_id, event_id, star_rating, feedback; RLS on, nothing granted to anon/authenticated, service_role only; a BEFORE INSERT OR UPDATE trigger validates event_id belongs to tenant_id. The table deliberately has no author, no date and no time.
- Latest migration on dev is 20261210000095_roster_sync_on_group_membership.sql. Confirm the next free number (expected 20261229000096).
- `getDashboardStats(tenantId, memberId, role, eventId)` in src/features/reports/report.repository.ts (~line 1226) reads event_feedback with `.select('star_rating, feedback')`, computes average/rounded/count/breakdown from the same rows, and builds the feedback list with `orderAnonymousFeedback` (src/features/reports/anonymous-feedback.ts, shuffle then stable sort by rating). It already receives `role`. `DashboardStatsResult.rating.feedback` is `{ star_rating, feedback }[]` (~line 1185).
- The route app/api/reports/dashboard/stats/route.ts is open to every authenticated role and returns `{ data: stats }`.
- `isAdminTier(role)`, `requireRole('ADMIN')` (rank based: ADMIN, SR_COORDINATOR, COORDINATOR, COMMUNITY_SERVANT) and `errorResponse(code, message, status)` are in src/lib/auth/middleware.ts.
- Audit: `write_audit_log(tenant, entity_type, entity_id, action, actor_id, before, after)`. `audit_redact_identifiers` only trims entity types 'member' and 'invitation'; every other type passes through unchanged. So THIS DIP must build the audit payload from ids only; nothing filters it for you.
- Existing admin-action pattern for reference: src/features/attendance-overrides/ (route, service, repository calling an SQL function) and POST /api/attendance/override.
- scripts/test-fp257-anonymous-feedback.ts currently asserts a Board feedback entry has exactly the keys feedback and star_rating, for an ADMIN caller. That check will change (see plan step 7).
- NOT verified (check and report): (a) every consumer of event_feedback and of `getDashboardStats` (grep app, src, scripts); (b) whether the web audit-log screen (app/admin/(shell)/audit-logs) maps entity types to labels and needs one for 'event_feedback'; (c) the canonical error codes in Engineering Spec section 6 (project knowledge). Use only existing codes: VALIDATION_ERROR, NOT_FOUND_IN_TENANT, FORBIDDEN_SCOPE, and say if you found something better.
- Invariants: tenant id always from the JWT, never from the body. Feedback stays unlinked to a person. No change to attendance, RSVP, or formation rules. No new endpoint under /attendance.

### Implementation Plan
1. Bootstrap: save this DIP verbatim to documentation/dips/DIP-FP-333-web.md first. Create the branch off current dev.

2. Migration `supabase/migrations/20261229000096_event_feedback_hide.sql` (idempotent; written to disk and validated locally only):
   a. `ALTER TABLE public.event_feedback ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN NOT NULL DEFAULT false;` A boolean, NOT a timestamp: the table must keep holding no date or time. When it was hidden is in the audit log.
   b. Function `public.set_event_feedback_hidden(p_tenant_id UUID, p_feedback_id UUID, p_hidden BOOLEAN, p_actor_member_id UUID) RETURNS TABLE (id UUID, is_hidden BOOLEAN, changed BOOLEAN)`, LANGUAGE plpgsql, SECURITY DEFINER, `SET search_path = public, pg_catalog`. One transaction: `SELECT ... FROM event_feedback WHERE id = p_feedback_id AND tenant_id = p_tenant_id FOR UPDATE`; if no row, RAISE EXCEPTION with the exact text 'NOT_FOUND_IN_TENANT'. If is_hidden already equals p_hidden: return changed = false and write NO audit entry. Otherwise update the flag and call `write_audit_log(p_tenant_id, 'event_feedback', id, CASE WHEN p_hidden THEN 'hide' ELSE 'unhide' END, p_actor_member_id, NULL, jsonb_build_object('id', id, 'event_id', event_id, 'is_hidden', p_hidden))` and return changed = true. The audit payload contains those three keys and NOTHING else: no feedback text, no star rating.
   c. Privileges: `REVOKE EXECUTE ... FROM PUBLIC, anon, authenticated; GRANT EXECUTE ... TO service_role;`. No new table, so no new tenant trigger is needed (state that in the PR).
   d. Add a header comment: apply BEFORE merging, because the new code calls this function and reads is_hidden.

3. New files `src/features/event-feedback/event-feedback.repository.ts` (calls the RPC, maps the "NOT_FOUND_IN_TENANT" exception to an error with that code) and `event-feedback.service.ts` exporting `setFeedbackHidden(tenantId, actorMemberId, role, feedbackId, hidden)`. The service re-checks `isAdminTier(role)` and throws code FORBIDDEN_SCOPE otherwise (defence in depth), and validates that feedbackId is a UUID and hidden is a boolean (code VALIDATION_ERROR).

4. New route `app/api/event-feedback/[feedbackId]/route.ts`: PATCH only, wrapped as `withAuth(req, requireRole('ADMIN')(...))`. Body `{ "hidden": true | false }`. Tenant and actor come from ctx. Success: `NextResponse.json({ data: { id, hidden, changed } }, { status: 200 })` (JSON envelope; never an empty 204). Errors via errorResponse: VALIDATION_ERROR 400, NOT_FOUND_IN_TENANT 404, FORBIDDEN_SCOPE 403.

5. Board query (`getDashboardStats` in report.repository.ts, plus its pass-through in report.service.ts and the stats route): add an optional fourth argument `options?: { includeHidden?: boolean }`. The stats route sets `includeHidden = searchParams.get('include_hidden') === 'true'` and passes it. Then in the repository:
   - Select `id, star_rating, feedback, is_hidden` for the event and tenant.
   - Average, rounded, rating_count and breakdown are computed from ALL rows, hidden or not (hidden comments still count in the numbers).
   - Default (everyone, and anyone who does not ask): the feedback list holds only non-hidden, non-blank comments, each as exactly `{ star_rating, feedback }`. No `id`, no `hidden` key. Same shape as today, so old phones are unaffected.
   - Only when `includeHidden === true` AND `isAdminTier(role)`: the list also includes hidden comments, and EVERY entry is `{ id, star_rating, feedback, hidden }`. A non-Admin-tier caller who sends include_hidden=true gets the default response, not an error, and nothing extra.
   - Ordering still goes through the unchanged `orderAnonymousFeedback` (do not edit that file). Never order or sort by id, and do not sort hidden entries differently. The id is a random UUID, so it does not reveal submission order.
   - Update the FP-257 comment above the function: it now selects id, only for Admin tier on request, so an Admin can hide a comment; ids are random and never revealed to others.

6. Do not change event_feedback's constraints, the self-report write path, or redact_removed_member_personal_text(). Say in the PR that hiding does not touch removal (feedback has no author).

7. Tests. New script `scripts/test-fp333-hide-feedback.ts` (force-add; calls assertLocalDb() first; local database after supabase db reset; follow the structure of scripts/test-fp257-anonymous-feedback.ts). Cover:
   - Schema: is_hidden exists, NOT NULL, default false; event_feedback still has no timestamp column.
   - Hide and unhide by ADMIN and by COORDINATOR (a synonym) work; LEADER, PASTORAL_LEADER and MEMBER get FORBIDDEN_SCOPE from the service and no change in the database.
   - A planted unique phrase: after hide, the default Board response for a MEMBER and for a LEADER does not contain it anywhere in the JSON, but rating_count, average and breakdown still include that comment's rating.
   - include_hidden: for an Admin-tier caller it returns the hidden comment with id and hidden true, plus every other entry with id and hidden false; for a MEMBER or LEADER who passes the option, the response equals the default (no id key anywhere).
   - Default response entries have exactly the keys star_rating and feedback.
   - Unhide restores the comment for MEMBER and LEADER.
   - Idempotent: hiding twice gives changed false the second time and exactly one 'hide' audit entry; likewise for unhide.
   - Audit: the planted phrase appears in no audit_logs row; each entry has entity_type 'event_feedback', actor_id equal to the admin member id, and after_value keys exactly id, event_id, is_hidden.
   - Another community: an id from community Two used with community One's token context gives NOT_FOUND_IN_TENANT and no change; community Two's data is untouched.
   - Unknown id and a non-UUID id behave as specified.
   - Privileges: anon and authenticated cannot execute set_event_feedback_hidden (has_function_privilege); service_role can.
   - Migration idempotency: apply the migration file a second time with psql and show it succeeds with no error and no data change.
   - orderAnonymousFeedback is unchanged: `git diff origin/dev HEAD -- src/features/reports/anonymous-feedback.ts` is empty.
   - Update `scripts/test-fp257-anonymous-feedback.ts` minimally: the check that an Admin's Board entry has exactly feedback and star_rating must instead check the default (no option) response, or a LEADER's, for exactly those two keys. Say exactly what changed; keep every other check.

8. Checks: npx tsc --noEmit; lint on changed files; the new script; scripts/test-fp257-anonymous-feedback.ts; scripts/test-fp236-audit-redaction.ts; and the existing self-report and confirmation scripts. Report counts.

9. Commit, push, and open the PR with `gh pr create --base dev`.

### Files to Create/Modify
Create:
- supabase/migrations/20261229000096_event_feedback_hide.sql
- src/features/event-feedback/event-feedback.repository.ts
- src/features/event-feedback/event-feedback.service.ts
- app/api/event-feedback/[feedbackId]/route.ts
- scripts/test-fp333-hide-feedback.ts
- documentation/dips/DIP-FP-333-web.md
Modify:
- src/features/reports/report.repository.ts (getDashboardStats only)
- src/features/reports/report.service.ts (pass the option through)
- app/api/reports/dashboard/stats/route.ts
- scripts/test-fp257-anonymous-feedback.ts (as in step 7)
- app/admin/(shell)/audit-logs/... only if step (b) of Grounding shows a label map that needs 'event_feedback'; otherwise untouched.
Must stay untouched (show `git diff origin/dev HEAD -- <file>` with zero output): src/features/reports/anonymous-feedback.ts, src/features/self-reports/*, supabase/migrations/20261120000088_anonymous_event_feedback.sql, and every file under app/admin except the optional audit-log label.

### Migration Files
Described in step 2. Written to disk, validated locally with `supabase start` and `supabase db reset`, NEVER applied to any remote database by Claude Code. Joseph applies it in the Supabase SQL Editor after review, BEFORE merging this PR. Old code ignores the new column, so the migration alone is safe. Give Joseph a verification query in the PR, for example: `SELECT column_name, is_nullable, column_default FROM information_schema.columns WHERE table_name='event_feedback' AND column_name='is_hidden';` and `SELECT proname FROM pg_proc WHERE proname='set_event_feedback_hidden';` plus a privileges query for anon, authenticated and service_role.

### Branch Name
feature/FP-333-hide-feedback-web

### Commit Message
FP-333: Admin can hide and unhide feedback comments (web)

### Pull Request Description
Plain GitHub markdown. Map behavior to each acceptance criterion:
- AC1 Only Admin tier can hide/unhide; everyone else gets FORBIDDEN_SCOPE.
- AC2 Hidden text is absent from the Board for Leaders and members.
- AC3 Ratings still count when a comment is hidden.
- AC4 Audit entries hold ids only, no text and no rating.
- AC5 Another community's comment cannot be hidden.
- AC6 No author link added; order is still not submission order; ids are random UUIDs.
List deviations from this DIP with reasons. State exactly what was NOT tested (hosted database, a phone, a deployed build, concurrent hides). Include for Joseph: the migration order (apply before merge), the verification queries, and the post-merge check (one curl-free step: nothing to do on a phone yet; the mobile DIP follows).

### Jira Linkage
- PDEEpicID: not checked by Atlas; use the epic shown on FP-333.
- PDEStoryID: FP-333

### Stop Point
Save this DIP verbatim to documentation/dips/DIP-FP-333-web.md as your FIRST action, before any code or migration work, and do not append executor notes or anything else to that file afterwards. Executor observations (deviations, omissions, assumptions) go only in the PR description. Branch off current dev; open the PR with `gh pr create --base dev`; quote the base in your report. Do NOT stack on any other branch. Do not apply any migration to a remote database and do not merge: Joseph applies the migration after review, then tests and merges manually. The shared folder rule applies: Joseph will not run git or deploy commands in the web folder until you report.
Include full git diffs for every file in your completion report (nothing elided), and for the files that must stay untouched show `git diff origin/dev HEAD -- <file>` with zero output.
