# DIP — FP-293 (Web): Member emails never leave the server; restrict open directory reads

## Not covered — deliberately excluded
- Mobile: no change. CC-mobile's read-only check (2026-12-02, origin/dev 0ee6e80) found the app never reads another member's email, user_id, role or deleted_at from these endpoints, and tolerates the trimmed responses.
- GET /api/groups and GET /api/groups?id= (the phone's pickers use them): unchanged.
- app/api/assignments/my-members: gate unchanged (it uses a literal `ctx.role === 'MEMBER'`; that fail-open pattern belongs to FP-294/F-09). Only its email column goes away through the shared service.
- POST /api/members (createMember) echoing the email the Admin just typed: unchanged; it has no UI caller.
- RoleReassignForm "pending invite" emails and the Invitations page for NOT-yet-accepted invitations: deliberately KEPT (Joseph's decision: the Invitations page is the single place an email is shown, because an Admin must be able to resend).
- A person's OWN email on their own profile (GET/PATCH /api/members/me, getMyProfile, updateMyProfile, ProfileForm): unchanged.
- F-05..F-11 of the FP-174 review and FP-295..FP-297: separate.

## Story Summary
Joseph decided on 2026-12-02 (recorded on FP-293): the app never shows a member's email to anyone, any role, Admin tier included, because names are enough to identify a person. The one exception is the Invitations page, for invitations that have not been accepted yet. Today any logged-in Member can call GET /api/members and GET /api/groups/:id/members and receive every member's email (FP-174 findings F-02), and GET /api/assignments and GET /api/tenant/settings are open to every role (F-04, F-12). Admin web pages also receive and display emails. This DIP removes email at the source (the service layer), restricts the open reads, and fixes the screens that displayed it.

## Repo Target
Web (Next.js) only: owgc-tech/flockpulse-web. No database migration. No mobile dependency (the phone tolerates the new responses; see Not covered).

## Grounding Check
VERIFIED by Atlas this session on dev b38b90c (after PR 271). Re-verify each before editing; if one is wrong, say so in the PR and use the right fact.
Server:
- src/features/members/service.ts: listMembers (line ~76) and getMemberById (~96) select `id, user_id, email, first_name, last_name, role, role_catalog_entry_id, deleted_at, created_at`. updateMember (~147) accepts `input.email` (sets `update.email`), selects `id, user_id, email, ...` (~175) and already strips user_id from its return. getMyProfile (~239) and updateMyProfile (~297) select email for the caller's OWN row: leave them alone.
- Callers of listMembers/getMemberById: app/api/members/route.ts and many admin server pages (events new/[id]/edit, groups page and [id]/edit, members page and [id]/edit and [id]/reassign, reports attendance/rsvp, training-progress, audit-logs, tasks auto-assign/unavailability). These pass whole member rows into client components, so email currently reaches the browser even where it is not displayed. Removing it in the service fixes all of them.
- updateMember has exactly one caller: app/api/members/route.ts PATCH (line ~67), which passes `email: body.email`. updateMember updates members.email only, NOT the Auth login email, so an Admin edit today makes them diverge; removing it is a fix.
- src/features/assignments/service.ts: getMyAssignedMembers (~line 199) and getGroupMembers (~228) select `members(id, email, first_name, last_name, role)`. Callers use ids and names (events/service.ts ~1274/1296, announcement.repository.ts ~151, reports/report.repository.ts ~26/649, admin pages, and the routes app/api/groups/[id]/members, app/api/assignments GET ?leaderMemberId and my-members). A grep of src/ for `\bemail\b` found no server code that reads `.email` from these results; re-run that grep.
- app/api/members/route.ts GET (no role gate) serves list (?includeDeleted=true) and ?id=. app/api/groups/[id]/members/route.ts GET: no role gate. app/api/assignments/route.ts GET: base list has no role gate; `?leaderMemberId=` is already requireAdmin. app/api/tenant/settings/route.ts GET: no role gate, returns getTenantSettings() in full (src/features/tenant/service.ts ~31: id, name, attendance_window_hours, rsvp_closure_days_default, task_assignment_limit, rsvp_nudge_days_1/2/3, logo_url, tagline, description, invite_email_subject, invite_email_body, timezone, created_at).
- Web callers: no web code fetches GET /api/assignments (base), GET /api/groups/:id/members, or GET /api/tenant/settings over HTTP (admin pages call services directly; GroupEditForm uses POST/DELETE /api/assignments only). Re-verify with grep for `/api/assignments`, `/api/groups/`, `/api/tenant/settings`, `/api/members` in app/ and src/.
- src/features/invitations/invitation.service.ts: listInvitations (~170) returns InvitationDisplayRow (email, status ...) via listInvitationsWithNames; GET /api/invitations is Admin-only. The Invitations page and RoleReassignForm (pending invites) keep emails.
Mobile (from CC-mobile's report, read-only, origin/dev 0ee6e80): bare GET /api/members is called by GroupMemberChipPicker for non-MEMBER roles (reads id, first_name, last_name); GET /api/members?id= by Event Detail for every role (first_name, last_name); no callers of GET /api/groups/:id/members or GET /api/assignments; GET /api/tenant/settings by every role for name, logo_url and rsvp_nudge_days_1/2/3 only.
Admin screens that display or use a member email (lines from Atlas's grep): MembersTable.tsx (Email column, line 24/37), MemberEditForm.tsx (editable Email field, lines 27/52/167-168), GroupEditForm.tsx (type line 12, column 216/224) and groups/[id]/edit/page.tsx line 43 cast, FormationProgressBrowser.tsx (lines 11, 26, 41 search, 87), AttendanceReportBrowser.tsx (21, 82-84), RsvpReportBrowser.tsx (21, 55-57), AuditLogBrowser.tsx (9, 29-31). Types: src/features/members/member.types.ts (MemberRow.email, line 17), src/features/groups/group.types.ts (GroupMemberRow.email, line 15). Many pages cast rows with `as unknown as MemberRow`, so tsc will NOT find every leftover `.email`; you must grep.
Domain rules: no change to RSVP, attendance or formation; tenant still from the JWT; removed members still return only placeholders; no migration, no new table, no grants.

## Implementation Plan
Bootstrap first: save this DIP verbatim to documentation/dips/DIP-FP-293.md before any code; never append to it. Then branch feature/FP-293-hide-member-emails off CURRENT dev (git fetch first; quote the commit).
1. Service layer (single source of truth):
   a. listMembers and getMemberById: remove `email` from the select. Remove `user_id` too ONLY if grep shows no reader of `.user_id` on their results (report what you found); otherwise keep it and say so.
   b. updateMember: remove `email` from UpdateMemberInput, from the update object and from the select; keep user_id internally as today.
   c. getMyAssignedMembers and getGroupMembers: remove `email` from the joined select.
2. Pure helpers (testable, in src/features/members/):
   a. memberDisplayName(m: { id: string; first_name?: string|null; last_name?: string|null }): the trimmed "first last", else `Member ${id.slice(0, 4)}`. Never uses an email.
   b. shapeMemberForViewer(row, role): Admin tier (isAdminTier) gets the row as is (it no longer has email); every other role gets ONLY { id, first_name, last_name }. Fail-closed for unknown roles.
   c. shapeTenantSettingsForViewer(settings, role): Admin tier gets everything as today; every other role gets ONLY { name, logo_url, rsvp_nudge_days_1, rsvp_nudge_days_2, rsvp_nudge_days_3 }.
   d. blankAcceptedInvitationEmail(rows): returns rows where status === 'ACCEPTED' have email set to '' (the type stays string). Apply it inside listInvitations so GET /api/invitations and the page both get it.
3. Routes:
   a. GET /api/members: bare list requires Leader tier or above (use requireRole('LEADER'), quote the exact error code it returns); `?includeDeleted=true` is honoured for Admin tier only (others get the active-only list); `?id=` stays open to every role. Every response goes through shapeMemberForViewer.
   b. GET /api/groups/:id/members: requireRole('ADMIN').
   c. GET /api/assignments without leaderMemberId: requireAdmin (the `?leaderMemberId=` branch already is).
   d. GET /api/tenant/settings: response through shapeTenantSettingsForViewer.
   e. PATCH /api/members: stop passing body.email; an `email` in the body is ignored (not an error).
4. Admin UI (remove every member email; keep Invitations):
   - MembersTable.tsx: delete the Email column.
   - MemberEditForm.tsx: delete the Email field, its state and the `email` in the request body.
   - GroupEditForm.tsx and groups/[id]/edit/page.tsx: delete the Email column and the field in the type/cast.
   - FormationProgressBrowser.tsx: remove the email line and remove email from the search filter (search by name only).
   - AttendanceReportBrowser, RsvpReportBrowser, FormationProgressBrowser, AuditLogBrowser: replace their local memberDisplayName copies with the shared helper.
   - InvitationsTable.tsx: for ACCEPTED rows show a neutral label such as "Joined" in the Email cell (the server now sends an empty email there); PENDING and REVOKED keep the email; the revoke prompt keeps using the email (it only exists for PENDING).
   - member.types.ts and group.types.ts: remove `email` from MemberRow and GroupMemberRow (verify neither type is also used for the user's own profile before removing; if one is, split it).
5. Leftover sweep: after the changes grep app/ and src/ for `\.email\b` and `email:` and list every remaining hit with a one-word reason. Allowed remaining: invitations, RoleReassignForm pending invites, registration, login/auth, own profile (/me, ProfileForm), tenant invite template fields, createMember echo. Anything else must be removed or justified in the PR.

## Files to Create/Modify
documentation/dips/DIP-FP-293.md (verbatim, frozen); src/features/members/service.ts; src/features/assignments/service.ts; src/features/tenant/service.ts only if needed; src/features/invitations/invitation.service.ts; new helper files under src/features/members/ (and tenant/invitations if you prefer); app/api/members/route.ts; app/api/groups/[id]/members/route.ts; app/api/assignments/route.ts; app/api/tenant/settings/route.ts; the admin files listed in step 4; src/features/members/member.types.ts; src/features/groups/group.types.ts; scripts/test-fp293.ts (new; scripts/ is gitignored, so git add -f).
Do NOT touch: any supabase/migrations file, src/lib/auth/middleware.ts, mobile code, getMyProfile/updateMyProfile/ProfileForm. Show `git diff dev [branch] -- supabase src/lib/auth/middleware.ts` with zero output.

## Migration Files
None.

## Branch Name
feature/FP-293-hide-member-emails

## Commit Message
FP-293: stop returning member emails and restrict open directory reads

## Tests (required)
scripts/test-fp293.ts (standalone tsx):
- shapeMemberForViewer for ADMIN, SR_COORDINATOR, COORDINATOR, COMMUNITY_SERVANT (full row, no email key), LEADER, PASTORAL_LEADER, MEMBER and an unknown role (only id, first_name, last_name; no email, user_id, role).
- shapeTenantSettingsForViewer: Admin tier sees invite_email_body and timezone; all others get exactly the five fields.
- blankAcceptedInvitationEmail: ACCEPTED -> '', PENDING and REVOKED unchanged.
- memberDisplayName: with name, with only first name, with no name (-> "Member xxxx"), never an email.
- A test that reads the select strings in members/service.ts and assignments/service.ts fails if `email` appears in the listMembers, getMemberById, updateMember, getMyAssignedMembers or getGroupMembers selects (but not in getMyProfile/updateMyProfile).
Run npx tsc --noEmit, the new script, and the existing scripts that touch members, assignments, reports or invitations; say which fail and whether they also fail on clean dev. Say plainly in the PR what was NOT tested: HTTP routes end to end, real Member/Leader/Admin logins, the browser screens, the phone.

## Pull Request Description
Plain GitHub markdown. Map behavior to Joseph's decision and each endpoint (before and after for Member, Leader, Admin), list the leftover-email grep with reasons, list deviations from this DIP with reasons, and give Joseph's manual steps: (1) merge into dev, wait for Vercel Ready; (2) as Admin on dev open Members, a group edit page, the Attendance and RSVP reports, Formation Progress and Audit Logs: no email appears anywhere, names show; (3) open Edit Member: no Email field, saving a name or role still works; (4) open Invitations: pending invitations still show the email and Revoke works, an accepted one shows "Joined"; (5) as a Member, console test GET /api/members -> 403 (bare list) and GET /api/members?id=<id> -> only id, first_name, last_name; GET /api/groups/<id>/members and GET /api/assignments -> 403; GET /api/tenant/settings -> only the five fields; (6) on the phone as a Leader open Create Event and its member picker: names still load.

## Jira Linkage
- PDEEpicID: FP-5
- PDEStoryID: FP-293

## Stop Point
Save this DIP verbatim to documentation/dips/DIP-FP-293.md and do not append executor notes, observations, or any other content to that file after the initial save. Executor observations belong exclusively in the PR description. Branch off current dev and open the PR with gh pr create --base dev; quote the base in your report and do NOT stack it on any other branch. Do not apply any migration to a remote database (there is none in this job) and do not merge: Joseph tests and merges manually.

Include full diffs for every file in your completion report per Section 5, rule 13, not a summary.
