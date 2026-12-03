# FP-174 — Internal security review of the web API (2026-12)

Read-only review by reading code. Base: `origin/dev` at `17c1864` (Merge PR #268). Nothing was run: no server, no hosted or local database, no browser, no concurrency tests. Nothing was fixed.

## Summary

All 70 `app/api/**/route.ts` files run through `withAuth`, and the way tenant, role and member id reach a handler is sound: the tenant comes from the Auth server's own copy of `app_metadata.tenant_id`, and the role and member id are looked up from `members` on every request, so nothing the client sends can change them. I found no route that takes a tenant id from the body, query or path, and every id-by-path route I traced filters by the caller's tenant. The review did find three High issues. (1) A `PASTORAL_LEADER` account is not scoped like a Leader in the confirmations code, so it can list every pending self-report in the community, with decline reasons, and confirm or reject any member's attendance (F-01). (2) Any `MEMBER` can download the whole community directory with emails through `GET /api/members` and `GET /api/groups/:id/members` (F-02). (3) `POST /api/assignments` never checks that `memberId` belongs to the caller's tenant, and the database trigger that guards the table checks `group_id` and `leader_member_id` but not `member_id`, so an Admin of one community can attach another community's member to their own group and read that member's name and email back (F-03). There are three Medium findings (open assignment map, Leader-tier reads that ignore "assigned members only", the invitation email being a free-form mail relay) and six Low or hardening items. Nothing Critical was found. Several conclusions depend on RPC (SQL function) bodies that I did not read; Section 6 lists them so nobody reads "no finding" as "proved safe".

Severity counts: Critical 0, High 3, Medium 3, Low 6 (F-07 to F-12), plus informational notes.

---

## 1. Grounding check (re-verified first)

| Claim in the DIP | Result |
|---|---|
| dev tip `17c1864`, read-only | Correct. `git fetch` showed `origin/dev` = `17c1864`. The branch was created from it. |
| `app/api` has 70 `route.ts`; all 70 mention `withAuth` | Correct (70 / 70). |
| 49 mention `requireRole`; 21 do not | Counts correct, but misleading: **one of the 49 (`members/me/route.ts`) only names `requireRole` in a comment.** 48 call it. So 22 routes have no role gate at all, and **16 more are mixed** (the write methods are gated, the reads are open): `courses`, `courses/[id]`, `modules`, `modules/[id]`, `talks`, `talks/[id]`, `tasks`, `event-types`, `groups`, `members`, `role-catalog`, `tenant/settings`, `assignments` (GET), `events/[id]` (GET), `events/[id]/roster` (GET), `event-tasks-assignments` (GET). "Mentions requireRole" is not a safe proxy for "role-gated". |
| `middleware.ts` exports Role, AuthContext, RouteHandler, isExactlyLeaderTier, isAdminTier, isLeaderTierOrAbove, errorResponse, requireRole, withAuth | Correct (9 exports, `src/lib/auth/middleware.ts:13–115`). |
| `scripts/security/` tracked with the 3 files; `documentation/security/` has BRANCH-PROTECTION-SETUP.md | Correct (`git ls-files` shows all four). |
| Domain rule: "RSVP roster ... removed members hidden" (FP-240) | True for the member view (`hideRemoved: true`). **Not true for the admin view** (`?view=admin`) or the RSVP/attendance reports, which list removed members as anonymised placeholders. See F-12. |
| Domain rule: "Leader sees only the members assigned to them" | Not enforced everywhere: F-01, F-02, F-05. |
| Engineering Spec section 6 (canonical error codes) | **Not in this repo**, so I could not check codes against it. Section 5 lists every code the API uses and flags near-duplicates. |

---

## 2. How tenant, role and member id reach a handler (`src/lib/auth/middleware.ts`, read in full)

1. `withAuth` (line 115) requires `Authorization: Bearer <jwt>`. It calls `supabase.auth.getUser(token)` with the anon key (line 132), so the Auth server validates the token on every request. A revoked or deleted user fails here.
2. `tenantId` = `user.app_metadata.tenant_id` (line 139). `app_metadata` can only be written with the service role, so a client cannot change it.
3. A service-role lookup then reads `members` where `user_id = user.id AND tenant_id = tenantId AND deleted_at IS NULL` (lines 150–156). `role` and `memberId` come **from the database row, not from the token**, so a role change takes effect on the next request. `members.user_id` is globally `UNIQUE` (migration `20260629000000`), so one login belongs to exactly one member in one tenant.
4. `ctx = { userId, role, tenantId, memberId }` is passed to the handler. The billing gate runs first (fail-open on lookup error, `BILLING_ENFORCEMENT=off` ignored in production). Dynamic path params are read by each route from Next's `params`, never put in `ctx`.

Nothing a caller sends can change `ctx`. Weak points (all hardening, not exploitable today):
- `withAuth` is applied by hand in each route file. A new route that forgets it is public. Nothing enforces it (no lint rule or test). The site gate in `src/lib/site-gate.ts` returns 404 for `/api` only on the gated hosts, which is not an auth control.
- `requireRole` fails open for an unknown role value (F-09).
- `member.tenant_id !== tenantId` (line 163) can never be true because the query already filters on it. It is harmless dead code.

---

## 3. Findings (sorted by severity)

Evidence labels: **confirmed by reading** means I read the route and the service, repository or migration code that makes it true. None were reproduced against a running system.

### HIGH

#### F-01 — `PASTORAL_LEADER` is not scoped like a Leader in the confirmations code (Leader-scope bypass)
- **Where:** `src/features/confirmations/confirmation.service.ts:39` (`listPendingConfirmations`) and `:69` (`submitConfirmation`) test `callerRole === 'LEADER'`. The routes `app/api/confirmations/pending/route.ts` and `app/api/confirmations/[selfReportId]/route.ts` gate with `requireRole('LEADER')`, which admits every rank-2 role (`middleware.ts:40–41`: `LEADER` and `PASTORAL_LEADER` both rank 2).
- **Exploit:** a member whose role is `PASTORAL_LEADER` sends `GET /api/confirmations/pending` → `memberIdFilter` stays `null`, so `getPendingConfirmations` (`confirmation.repository.ts`) returns every pending self-report in the community: member names, event, and `rsvp_status` with `rsvp_reason`. They then send `POST /api/confirmations/{selfReportId}` `{"decision":"CONFIRM"}` for a member who is not assigned to them. The "assigned to you" check at `:69` is skipped, and `resolve_leader_confirmation` writes the attendance record.
- **Impact:** reads decline reasons for members the caller does not lead (breaks FP-240) and writes attendance for them. This is the exact bug the comment at `middleware.ts:45–54` warns about; `report.service.ts`, `formation/progress` and the other routes were fixed in FP-113/114, these two were missed.
- **Read to confirm:** `middleware.ts` (rank table), both confirmation routes, `confirmation.service.ts` (whole file), `confirmation.repository.ts` (`getAssignedMemberIds`, `getPendingConfirmations`). A repo-wide grep for literal role comparisons (`role === 'LEADER'` etc.) found only these two real uses.
- **Status:** confirmed by reading. It needs a community with a `PASTORAL_LEADER` account, which the role model allows.
- **Fix:** replace both literals with `isExactlyLeaderTier(callerRole)`. Add a test that runs both functions with a `PASTORAL_LEADER` role.

#### F-02 — Any `MEMBER` can read the whole community directory, with emails
- **Where:** `app/api/members/route.ts:10–28` (GET has no role gate; `?id=` and `?includeDeleted=true` are also open) → `src/features/members/service.ts:76` (`listMembers`) and `:96` (`getMemberById`), which select `id, user_id, email, first_name, last_name, role, role_catalog_entry_id, deleted_at, created_at`. Same data through `app/api/groups/[id]/members/route.ts:14` → `src/features/assignments/service.ts:184` (`getGroupMembers`: `id, email, first_name, last_name, role`). Every community has an "Everyone" system group (migration `20260727000061`), and `GET /api/groups` is also open to every role, so any member can find its id.
- **Exploit:** a plain member sends `GET /api/members`, or `GET /api/groups` then `GET /api/groups/{everyoneGroupId}/members`. Result: every active member's name, email, role and Auth user id.
- **Impact:** breaks "a Leader sees only their assigned members" and exposes every member's email to every other member. Also exposes `user_id` (Auth uuid), which no client needs. Removed members come back as placeholder rows ("Deactivated User", `deleted-<id>@deleted.invalid`), so no real data leaks that way.
- **Read to confirm:** both routes, `members/service.ts` (whole file), `assignments/service.ts` (whole file), migration `20261120000087` (what `remove_member` scrubs).
- **Status:** confirmed by reading. Whether the mobile app relies on this for non-Admin screens (pickers, task assignees) is a product question I could not answer from the web repo.
- **Fix:** gate `GET /api/members` and `GET /api/groups/:id/members` at `LEADER` or above. For Leaders return only assigned members (or `id` + names for pickers). Always drop `email` and `user_id` for non-Admin tiers.

#### F-03 — `POST /api/assignments` accepts a `memberId` from another community; the DB trigger does not check it either
- **Where:** `app/api/assignments/route.ts:35–54` passes the body's `memberId` straight to `createGroupAssignment` / `createLeaderAssignment` (`src/features/assignments/service.ts:34`, `:57`), which insert `{ tenant_id: ctx.tenantId, member_id: <body> }`. The guard trigger `validate_assignment_tenant()` (latest body: `supabase/migrations/20261004000079_removed_members_leave_no_live_links.sql:51–80`) checks `group_id` and `leader_member_id` against `NEW.tenant_id`, but **never checks `NEW.member_id`**. `assignments.member_id` has only a bare foreign key to `members(id)` (migrations `20260629000001`, `…000003`), so a member of any tenant satisfies it.
- **Exploit:** Admin of community A sends `POST /api/assignments {"memberId":"<uuid of a member in community B>","assignmentType":"GROUP","groupId":"<A's group>"}`. The row is created under tenant A. Any member of A then sends `GET /api/groups/<A's group>/members`; the embedded join `members!assignments_member_id_fkey!inner` (`assignments/service.ts:190`) is not filtered by tenant, so B's member's `id, email, first_name, last_name, role` come back. The same works for `assignmentType: LEADER` through `GET /api/assignments?leaderMemberId=` or `my-members`. If the group is "Everyone", the event-attendee trigger (`20260708000028`) also copies the foreign member into A's events (suspected, trigger body for assignments-driven rosters not fully traced).
- **Precondition:** an Admin account in any community, plus the victim's member uuid (random v4, not guessable, but it appears in `target`, roster and audit payloads of the victim's own community).
- **Read to confirm:** route, `assignments/service.ts` (whole), migrations `…000035` and `…000079` (trigger bodies), a grep of all migrations for other triggers or constraints on `assignments` (none touch `member_id`).
- **Status:** confirmed by reading code and migrations; not run against a database. If a later migration or a composite FK exists that I did not find, the exploit fails, so Joseph's two-account test should try exactly this request.
- **Fix:** in both service functions verify the member exists, is active and has `tenant_id = tenantId` (the same pattern as `validateAssignee`). Add a `member_id` check to `validate_assignment_tenant()`. Add `.eq('members.tenant_id', tenantId)` to the joined reads.

### MEDIUM

#### F-04 — `GET /api/assignments` has no role gate: every member can read the full "who leads whom / who is in which group" map
- **Where:** `app/api/assignments/route.ts:18–31`. Without `?leaderMemberId=` the handler runs as plain `withAuth` and returns `listAssignments(tenantId)`: all `member_id`, `assignment_type`, `group_id`, `leader_member_id` rows (`assignments/service.ts:22`). Only the `?leaderMemberId=` branch requires Admin.
- **Exploit:** a member sends `GET /api/assignments`. Combined with F-02 this maps every member to their pastoral leader and groups.
- **Read to confirm:** route and `listAssignments`. **Status:** confirmed by reading.
- **Fix:** require Admin (the web screens that use it are Admin screens) or scope the result to the caller's own rows.

#### F-05 — Leader-tier reads ignore "assigned members only" (unavailability list, and names inside errors)
- **Where:** `app/api/members/unavailability/route.ts:5,19` (gate: `LEADER`) → `listUnavailabilityForAdmin` → `listUnavailabilityForTenant` (`member_unavailability.repository.ts`), which returns `member_id`, first and last name, and the date ranges for **every** member of the tenant. There is no assigned-member filter and `memberId` is optional. The same pattern in two other places: the `MEMBER_UNAVAILABLE` 422 returns the unavailable member's full name when a Leader assigns a task to any member (`eventTaskAssignment.service.ts`, `mapUnavailabilityError`; the assignee check is tenant-wide, not Leader-scoped), and auto-assign `conflicts[]` returns `member_name` for any rostered member (`autoAssign.service.ts`, `computeUnavailabilityConflicts`). The meeting-resource clash 409 returns the booker's full name (`events/service.ts:142`, `bookedByName`).
- **Exploit:** a Leader sends `GET /api/members/unavailability?startDate=2026-12-01&endDate=2026-12-31` and gets every member's absence dates.
- **Impact:** who is away when is minor personal data, but it contradicts the Leader-scope rule. This one is probably deliberate for task planning, so it needs a product decision.
- **Status:** confirmed by reading (behaviour); whether it is a defect depends on the product rule.
- **Fix:** if the rule stands, scope Leader-tier to assigned members plus their own events' task candidates. If the wide view is intended, record it as an accepted exception in the spec.

#### F-06 — Invitation email: Admin-controlled HTML sent to any address; account-existence leak
- **Where:** `app/api/invitations/route.ts` (POST, Admin) → `src/features/invitations/invitation.service.ts:80–153`. The recipient `email` is free text from the body; the HTML body is the tenant's `invite_email_body` (up to 20 000 chars, set through `PATCH /api/tenant/settings` or the community server action, `tenant/service.ts`) rendered by plain `replaceAll` (`:33`) with no sanitising, and sent through the platform mailer (`:153`). There is no rate limit or per-tenant cap.
- **Exploit:** an Admin of any (including a throw-away) community sets the invite body to a phishing page, then sends `POST /api/invitations` with arbitrary recipient emails; the mail comes from the FlockPulse sender. Separately, `generateLink` is called first (`:80`); if the address already has a login in another community Auth refuses, and its message is returned to the caller in `INVITE_FAILED` (`:86–87`, route maps it to 502), telling the Admin that the address is registered on the platform (suspected: depends on Auth's exact message text).
- **Status:** the relay behaviour is confirmed by reading; the Auth message is suspected.
- **Fix:** sanitise or restrict the template (allow-list tags, links only to the invite URL), cap invitations per tenant per day, and return a generic message for `INVITE_FAILED`.

### LOW / HARDENING

#### F-07 — Event series: occurrence loop has no cap in COUNT mode (Admin-tier DoS)
`computeOccurrenceDates` (`src/features/events/event.types.ts:278–305`) loops `count` times in COUNT mode; the 1000 safety cap exists only in UNTIL mode. The per-frequency cap is checked after the array is built (`app/api/event-series/route.ts:38–48`). `count` is not type-checked, so `{"mode":"COUNT","count":1000000000}` from an Admin makes one invocation allocate until it dies. `convert-to-series` calls the same function (`event-series.service.ts:88`). Confirmed by reading. Fix: validate `Number.isInteger(count) && count <= cap` before looping.

#### F-08 — Report routes echo raw error codes and messages; bad ids give 500 elsewhere
Five report routes do `if (code) return errorResponse(code, err.message, 400)` for any thrown object that has a `code` (`reports/attendance/route.ts:25`, `reports/rsvp/route.ts:21`, `reports/attendance/matrix/route.ts:22`, `reports/rsvp/summary/route.ts:21`, `reports/attendance/percentage/route.ts:57`). A Postgres error such as an invalid uuid (`event_id=abc`) therefore returns the database's own code and message to a Leader. Most other routes let the same error escape as an unhandled 500. No cross-tenant data is involved; it is information leakage and noisy errors. Confirmed by reading. Fix: map known codes, return `VALIDATION_ERROR` for malformed uuids, and do not forward `err.message` of unknown errors.

#### F-09 — `requireRole` fails open for an unknown role value
`middleware.ts:80` is `ROLE_HIERARCHY[ctx.role] < ROLE_HIERARCHY[minimumRole]`. If `members.role` ever held a value missing from the table, the left side is `undefined`, `undefined < 3` is `false`, and the check passes for every role including `ADMIN`. Today the database `CHECK` (migration `20260715000038`) limits roles to the seven in the table, so this is latent. It would fire if a role is added to the database before the code. Fix: `if (!(ctx.role in ROLE_HIERARCHY) || … < …)` and also fail in `withAuth`.

#### F-10 — `POST /api/members` trusts a `userId` from the body and mislabels duplicates
`app/api/members/route.ts:47` → `createMember` (`members/service.ts:114`) inserts `user_id` from the body. A later `PATCH` of that member's role rewrites `app_metadata.role` for that Auth user (`members/service.ts:198–214`). Because `members.user_id` is globally unique, this works only for an Auth user that has no member row yet (for example a pending invitee), and the target uuid must be known. Separately any `23505` is reported as `DUPLICATE_EMAIL` (`members/service.ts:130`), so an Admin can probe whether a uuid already has a member row (409 vs 201). The route does not use this path in the product (invitations create members), so it can probably be removed. Suspected as an attack path, confirmed as a trust-the-client pattern.

#### F-11 — Unbounded lists and a `NaN` page size
`audit-logs` (`audit.repository.ts`, no limit or paging), `members`, `assignments`, `invitations`, `groups`, `courses` and the `events?status=` branch (`events/service.ts`, loads all candidates then filters) return everything. `GET /api/events?limit=abc` gives `Number('abc')` = `NaN`, which passes through `Math.min(Math.max(NaN,1),100)` (`events/service.ts:553`) and fails in the range call as a 500. All tenant-filtered, so size and cost only.

#### F-12 — Smaller exposures
- `GET /api/tenant/settings` (`app/api/tenant/settings/route.ts:7`) is open to every role and returns the invitation email subject and body templates, nudge settings and task limit (`tenant/service.ts` `getTenantSettings`).
- The admin roster (`events/[id]/roster?view=admin`, `route.ts:28`) and the RSVP and attendance reports list removed members as "Deactivated User" placeholders with their member id. FP-240 says removed members are hidden. No identifying data remains (the database scrubs it), so this is a rule mismatch only.
- `GET /api/events/:id` returns the full `target` (invited `member_ids` and `group_ids`) and the creator's name to any attendee (`events/service.ts` `getEventById`). Ids only.
- Free-text fields (`rsvp_reason`, self-report `reason`) have no length limit in code, and a non-string value reaches `.trim()` and throws a 500 (`self-report.service.ts:60`).

---

## 4. The 21 routes without `requireRole`, and what protects each one

All 21 run inside `withAuth`. "Self" means the data is selected by `ctx.memberId` and `ctx.tenantId` only.

| # | Route (methods) | What protects it instead | Verdict |
|---|---|---|---|
| 1 | `announcements/[eventId]/acknowledge` POST | Event looked up with tenant filter, must be an Announcement, and caller must be an `event_attendees` row (`announcement.service.ts`). | OK |
| 2 | `assignments/my-members` GET | Literal `role === 'MEMBER'` rejection, then `getMyAssignedMembers(tenant, ctx.memberId)`. Self only. | OK (a `MEMBER` is the only rank below Leader; fine) |
| 3 | `billing/status` GET | Tenant from `ctx`; returns only the state word. | OK |
| 4 | `event-tasks-assignments/mine` GET | Self (`ctx.memberId`). | OK |
| 5 | `event-tasks-assignments/[id]/response` POST | Tenant, member from `ctx`; assignee check inside RPC `submit_task_assignment_response` (RPC body not read). | OK at TS level |
| 6 | `events/mine` GET | Self; role widens to owned events (Leader) or all (Admin) in `listEventsForMember`. | OK |
| 7 | `events/[id]/reminder-context` GET | `assertCallerCanOpenEvent` (Admin, owner, attendee, or task holder), then tenant-filtered reads. | OK |
| 8 | `events/[id]/view` POST | Same `assertCallerCanOpenEvent`; version clamped to current. | OK |
| 9 | `formation/progress` GET | Member: self only. Leader: assigned set via `getAssignedMemberIds`. Admin: any, but every query filters by tenant. | OK |
| 10 | `groups/[id]/members` GET | Tenant filter only; no role check. | **F-02** |
| 11 | `meeting-resources` GET | Tenant filter; returns `id, name, join_url` of the community's fixed meeting rooms to any member (intended, per its header comment). | OK (note: join links are visible to all members) |
| 12 | `members/me/acceptance` GET, POST | Self. | OK |
| 13 | `members/me/unavailability` GET, POST | Self. | OK |
| 14 | `members/me/unavailability/[id]` PATCH, DELETE | Scoped by id, `member_id` and tenant in every query. | OK |
| 15 | `reports/dashboard/default` GET | Admin sees all; others only events they are an attendee of (`getVisibleEventIds`). | OK |
| 16 | `reports/dashboard/event-types` GET | Same rule. | OK |
| 17 | `reports/dashboard/events` GET | Same rule. | OK |
| 18 | `reports/dashboard/stats` GET | Tenant event check, then attendee check for non-Admin. Feedback comes from the author-less `event_feedback` table. | OK |
| 19 | `rsvps` POST | Attendee check first (so unknown and foreign-tenant events both answer 403), then RPC with tenant and member from `ctx`. | OK |
| 20 | `self-reports/pending` GET | Self. | OK |
| 21 | `self-reports` POST | Attendee check, then RPCs with tenant and member from `ctx`. | OK |

The mixed-gate routes (the 16 listed in Section 1) are in the inventory below with their open and gated methods spelled out.

---

## 5. Other searches the DIP asked for

### 5a. `serviceClient` and `"use server"` outside `app/api` (step 7)
- **Service-role client** appears in 37 files under `src` (36 under `src/features/**` plus `src/lib/auth/middleware.ts`). Every one is reachable only from `withAuth` routes or from the server actions below. Three `app/` files also create a service-role client directly: `app/admin/mfa-enroll/actions.ts`, `app/login/mfa-challenge/actions.ts` (both read the caller's own `mfa_trust_duration_days` by their own member id) and `app/reset-password/confirm/actions.ts`. No page or component under `app/` uses the key.
- **A DB-call scan** of every `.from()` and `.rpc()` in `src` and `app` for a tenant reference within 14 lines flagged five places. All five are safe: two own-member lookups in the MFA actions; `listInvitationsWithNames` group and member lookups (ids come from the tenant's own invitation rows; the group id is also guarded by `trigger_validate_invitation_group_tenant_scope`); `revoke_invitation` (the route first loads the invitation with a tenant filter, and the comment at `invitation.service.ts:180` says the RPC re-verifies); `complete_registration` (token-driven, not read).
- **Server actions** (16 files with `"use server"`; they bypass the billing gate, known, FP-283, not counted as a finding):

| File | Actions | Guard |
|---|---|---|
| `app/accept-terms/actions.ts` | `acceptTermsAction` | `getUser()` session; tenant and member from `app_metadata` |
| `app/admin/(shell)/actions.ts` | `signOutAction` | none needed |
| `app/admin/(shell)/community/actions.ts` | 7 community settings actions + logo upload | token → `getUser`; `isAdminTier` |
| `app/admin/(shell)/profile/actions.ts` | `updateMyProfileAction` | token → `getUser`; self only |
| `app/admin/(shell)/profile/ChangePasswordForm.tsx` | inline action (matched on the `"use server"` text) | session |
| `app/admin/(shell)/restore/actions.ts` | list and restore deleted courses, modules, talks | `isAdminTier`; tenant-filtered |
| `app/admin/(shell)/training/actions.ts` | course, module, talk CRUD and reorder | `isAdminTier`; tenant-filtered |
| `app/admin/(shell)/training-progress/actions.ts` | `getMemberProgressAction`, `recordManualCompletionAction` | Leader-tier or Admin; Leader limited to assigned members; client-sent `tenantId` and `adminMemberId` are compared to the token's values |
| `app/admin/invite/actions.ts` | `sendInviteAction` | `isAdminTier` (shares F-06) |
| `app/admin/mfa-enroll/actions.ts` | `startMFAEnrollAction`, `verifyMFAEnrollAction` | session |
| `app/login/actions.ts` | `loginAction` | credentials; Leader tier or above only |
| `app/login/mfa-challenge/actions.ts` | `mfaChallengeAction` | session |
| `app/register/complete/actions.ts` | `getInviteRoleTitleAction`, `completeRegistrationAction` | invite token; tenant and role from the invite's `app_metadata` |
| `app/register/founder/complete/actions.ts` | `completeFounderRegistrationAction` | public by design (creates a community); not reviewed in depth |
| `app/reset-password/actions.ts`, `…/confirm/actions.ts` | request and confirm reset | public by design; not reviewed in depth |

### 5b. Anything that trusts a client-sent `tenant_id`, role, member id or `is_admin` (step 8)
- `tenant_id`, `is_admin`: no API route reads either from a body, query or path. A grep of `app/api` for tenant, admin and role fields found only `body.role` in `members` PATCH (allowed because the route is Admin only, passed to `updateMember`; the database `CHECK` limits values) and `body.leaderMemberId` in the pastoral-leader route (validated inside the RPC).
- Client-sent **member ids** are accepted in these places. Each is verified except where noted: `attendance/override` (`isExpectedAttendee` with tenant), `formation/progress` (F-01-style scope check present), `assignments` POST (**F-03, not verified**), `members` POST `userId` (F-10), `event-tasks-assignments` assignee ids and `tasks/auto-assign` roster (verified against the tenant in `validateAssignee` and `validateRoster`), `reports/*?member_id` (intersected with the Leader scope; tenant filter in every query), `events`/`event-series` `target.member_ids` (silently ignored if foreign; the trigger joins on tenant), and the RPC-backed `reassign-owner`, `bulk-reassign-*`, `pastoral-leader` routes (tenant passed to the RPC; RPC bodies not read).
- Server actions take `tenantId` and `adminMemberId` as arguments but compare them with the verified token (`training-progress/actions.ts:35,56`).

### 5c. Mass assignment (step 5d)
No request body is spread into a database write in any route. Every route destructures named fields; `update*` services build their patches field by field. Services that do `{ ...input }` (`course`, `module`, `talk`, `role-catalog`, `event-type`, `task` services, `eventTaskAssignment.service.ts`) receive only the fields their routes pass, so there is no live problem; it is a latent one if a route later passes the whole body.

### 5d. Logging (step 5h)
The only `console.error` calls under `src` and `app/api` log ids, an error message, or `tenantId` (billing gate and status, event-view best effort, auto-assign version reads). A search for email, name and free-text words next to a log call found nothing. Audit entries: `write_audit_log()` keeps only `id, tenant_id, role, role_catalog_entry_id` for members and invitations (migration `20261006000083`); self-report audit entries carry no feedback (`20261120000088`). Other entity types (events, groups, rsvps) are audited as full rows; RSVP reasons are visible to Admin tier through `GET /api/audit-logs`, which matches FP-240 for Admin tier.

### 5e. Error codes (step "canonical error codes")
The Engineering Spec is not in the repo, so I could not compare against section 6. Codes used by `errorResponse` in `app/api`: `MISSING_FIELD`, `INVALID_BODY`, `VALIDATION_ERROR`, `NOT_FOUND`, `MISSING_PARAM`, `FORBIDDEN_SCOPE`, `INVALID_VALUE`, `NOT_FOUND_IN_TENANT`, `INVALID_TARGET`, `SYSTEM_MANAGED_GROUP`, `CROSS_TENANT_ACCESS`, `INVALID_STATE_TRANSITION`, `INVALID_FORMATION_LINK`, `INVALID_DATETIME`, `ATTENDANCE_NOT_OPEN`, `LOGIN_LINK_CLEAR_FAILED`, `INVALID_STATE`, `INVALID_ROLE`, `INTERNAL_ERROR`, `FORBIDDEN_ROLE`, `AUTH_DELETE_FAILED`, `ANNOUNCEMENT_MISSING_EVERYONE_GROUP`, `TIER_MISMATCH`, `SELF_REPORT_REASON_REQUIRED`, `SELF_REPORT_NOT_OPEN`, `SELF_REPORT_ALREADY_SUBMITTED`, `RSVP_REASON_REQUIRED`, `RSVP_CLOSED`, `REVOKE_FAILED`, `NO_FIELDS`, `NOT_PENDING`, `NOT_AN_ATTENDEE`, `METADATA_WRITE_FAILED`, `INVITE_FAILED`, `INVALID_TYPE`, `INVALID_TRANSITION`, `IMMUTABLE_FIELD`, `GUEST_COUNT_NOT_ALLOWED`, `GUEST_COUNT_EXCEEDS_MAX`, `DUPLICATE_INVITE`, `DUPLICATE_EMAIL`, `DUPLICATE_ASSIGNMENT`, `DELETE_USER_FAILED`, `CONFIRMATION_NOT_ALLOWED`, plus `AUTH_REQUIRED`, `INVALID_TOKEN`, `BILLING_READ_ONLY`, `BILLING_LOCKED` from the wrapper. Likely invented or duplicate (check against the spec): `INVALID_STATE` vs `INVALID_STATE_TRANSITION` vs `INVALID_TRANSITION` (three names for one idea), `INVALID_ROLE`, `INVALID_TYPE`, `NOT_AN_ATTENDEE` (the self-report route uses `FORBIDDEN_SCOPE` for the same situation), `NOT_FOUND` vs `NOT_FOUND_IN_TENANT` (used inconsistently), and the report routes' pass-through of raw database codes (F-08).
`NOT_FOUND` vs `FORBIDDEN_SCOPE` consistency (step 5g): event routes answer 404 for a missing or foreign-tenant event and 403 for an in-tenant event the caller may not open, so no cross-tenant existence leak (the in-tenant difference is an existence oracle for ids inside your own community, harmless). RSVP and self-report routes answer 403 for both cases because the attendee check runs first. Not a leak, just inconsistent.

---

## 6. What I did not read, and what was not tested

Not tested: no running server, no hosted or local database, no browser, no concurrency or race testing, no token or JWT tampering. Nothing here proves behaviour; it is code reading.

Not read (conclusions that depend on them are marked above or in the inventory):
- SQL bodies of the RPCs the routes call: `bulk_reassign_leader_members_with_audit`, `set_member_pastoral_leader`, `reassign_*_owner_with_audit` (event, group, bulk versions), `create_event_series_with_audit`, `convert_event_to_series_with_audit`, `cancel_event_with_audit`, `update_event_with_audit`, `create/update/delete_task_assignment`, `submit_task_assignment_response`, `auto_assign_task_slots`, `list_member_visible_events`, `is_member_assigned_to_event`, `get_event(s)_effective_status`, `admin_override_attendance`, `resolve_leader_confirmation`, `upsert_rsvp_with_audit`, `submit_self_report_no`, `member_acceptance_required`, `record_member_acceptance`, `complete_registration`, `reorder_*`, `list_event_task_assignee_states`. For these I checked that the TypeScript passes the caller's tenant id. Only the trigger-guarded cases (assignments, events, invitations, event feedback) were read in SQL.
- `src/features/tasks/refusedTasks.ts`, `events/modifiedFields.ts`, `computeIndicatorFlags`, the top half of `announcement.repository.ts`, `registration.service.ts`, `founder-registration.service.ts`, `auth/reset-*.ts` (public flows).
- Database privileges and row-level security (FP-229, out of scope); `scripts/security/*` were only listed.
- The mobile app (not in scope), so whether it needs any of the open reads in F-02, F-04, F-12 is unknown.

---

## 7. Checked and found fine

Each item below means I read the route and the code it calls, and did not find a way across a tenant or role line. Where an RPC is involved I say so.

- **Tenant isolation of the wrapper:** tenant from verified `app_metadata`, member and role from the database per request, soft-deleted members rejected, deleted Auth users rejected (`middleware.ts`, whole file).
- **Tenant filter on id lookups** (get, patch, delete by path or query id): `courses/[id]`, `modules/[id]`, `talks/[id]`, `event-types/[id]`, `tasks/[id]`, `role-catalog/[id]` (and `reassign`: tenant passed to RPC), `groups` (GET `?id=`, PATCH, DELETE), `members` (GET `?id=`, PATCH, DELETE), `invitations/[id]/revoke`, `assignments` DELETE, `events/[id]` (all methods), `events/[id]/cancel|publish|convert-to-series`, `event-series/[id]/cancel-remaining`, `event-tasks-assignments/[id]`. The repositories behind these all have `.eq('tenant_id', …)` (read: `course|module|talk|event-type|task|role-catalog` repositories, `events/service.ts`, `groups/service.ts`, `members/service.ts`).
- **Parent id checks on create:** `modules` POST (course), `talks` POST (module), `events` and `event-series` (event type, talk; meeting resource is also guarded by trigger `20260717000040` §5), `event-tasks-assignments` POST (event, task, assignee groups and members), `tasks/auto-assign` (task, roster, event types).
- **Role gates match the rules** for: Admin-only writes on formation, event types, tasks, role catalog, tenant settings, members, invitations, assignments, audit logs, attendance override, bulk reassign; Leader gates on events, announcements roster, reports, tasks assignment; `reports/attendance/percentage?granularity=COMMUNITY` correctly refuses Leader tier with `isExactlyLeaderTier`.
- **Leader ownership scope** (an exact Leader may change only events they own): `events/[id]` PATCH, `cancel`, `publish`, task assignment create, update and delete, `tasks/auto-assign` and its `slots` (owner filter in `listSlotsForTaskUpcoming`), `groups` PATCH (owner or Admin). Admin tier is unscoped as intended.
- **Leader assigned-member scope** is correctly applied (rank-based) in: `events/[id]/roster?view=admin`, `announcements/[eventId]/roster`, all `reports/*` (including the empty-list short-circuit, so a Leader with no assigned members gets nothing), `formation/progress`, and the Leader training-progress server action.
- **FP-240 roster:** the member view hides removed members and shows decline reasons only to Admin tier, the decliner's own leader and the decliner (`getEventRoster`, `canSeeReason`). The admin view shows reasons only for attendees inside the Leader's assigned set.
- **FP-221 refusal names:** `listTaskAssignmentsForEventWithRefusals` returns refusal data only to Admin tier or the event owner; everyone else gets empty `refused_by` and `assignee_states`.
- **Event visibility:** `canCallerOpenEvent` (Admin, owner, attendee or task holder) is used on `events/[id]` GET, `reminder-context`, `view`, `roster`, `event-tasks-assignments` GET and `announcements/roster`; `reports/dashboard/*` limit non-Admins to their own attendee rows; feedback comes from an author-less table.
- **Self-service routes** (`members/me/*`, `rsvps`, `self-reports`, `event-tasks-assignments/mine` and `/response`, `events/mine`, `announcements/acknowledge`): member and tenant only from `ctx`; the attendee check runs before any write.
- **Removed members:** `remove_member()` scrubs name, email and demographics, soft-deletes their assignments, deletes their unavailability and views, and redacts their free text and audit entries (migrations `…078`, `…079`, `…083`, `…087`). `getMyAssignedMembers`, `getGroupMembers` and the unavailability list exclude removed members. The only places that still surface a removed member (as a placeholder) are listed in F-12.
- **Mass assignment:** none in any route (Section 5c).
- **Logging and audit:** ids only (Section 5d).
- **Billing gate:** allowlist matching is exact-or-subpath with trailing-slash normalisation on the parsed pathname (`billing.state.ts`); it fails open on lookup error by design, and `BILLING_ENFORCEMENT=off` is ignored in production.

---

## Appendix A — Route inventory (all 70)

Columns: **Gate** is what each method requires beyond `withAuth` (`any` = every role; `L+` = `requireRole('LEADER')`; `Admin` = `requireRole('ADMIN')`; "owner" = a Leader is limited to events they own). **Tenant** is always `ctx.tenantId` (from the verified token) in every route. **Client ids** are those arriving from path (P), query (Q) or body (B). **Calls** is the service or repository function. Tables are those named in that code; "RPC" means the table access happens inside a SQL function I did not read.

| # | Path | Methods → gate | Client ids | Calls → tables | Notes |
|---|---|---|---|---|---|
| 1 | `announcements/[eventId]/acknowledge` | POST any | P eventId | `acknowledgeAnnouncement` → events, event_types, event_attendees, announcement_acknowledgements | attendee check |
| 2 | `announcements/[eventId]/roster` | GET L+ | P eventId | `assertCallerCanOpenEvent`, `getAnnouncementAcknowledgementRoster` → events, event_attendees, members, announcement_acknowledgements | Leader scoped to assigned |
| 3 | `assignments/bulk-reassign-leader` | POST Admin | B outgoing, incoming leader ids | `bulkReassignLeaderMembers` → RPC | RPC not read |
| 4 | `assignments/my-members` | GET non-MEMBER | none | `getMyAssignedMembers` → assignments, members | self |
| 5 | `assignments` | GET **any** (`?leaderMemberId` → Admin); POST, DELETE Admin | Q leaderMemberId, id; B memberId, groupId, leaderMemberId | `listAssignments`, `getMembersAssignedToLeader`, `createGroup/LeaderAssignment`, `softDeleteAssignment` → assignments, members | **F-03, F-04** |
| 6 | `attendance/override` | POST Admin | B event_id, member_id | `submitAttendanceOverride` → events, event_attendees, RPC | verified |
| 7 | `audit-logs` | GET Admin | Q entity_type, entity_id, action, actor_id, dates | `getAuditLogs` → audit_logs, members | no limit (F-11) |
| 8 | `billing/status` | GET any | none | `getTenantBillingRow` → tenants | state word only |
| 9 | `confirmations/[selfReportId]` | POST L+ | P selfReportId; B decision, leader_note | `submitConfirmation` → member_attendance_reports, RPC | **F-01** |
| 10 | `confirmations/pending` | GET L+ | none | `listPendingConfirmations` → member_attendance_reports, members, rsvps, events, RPC | **F-01** |
| 11 | `courses/[id]` | GET any; PATCH Admin | P id; B name, sequence_order, deleted_at | `getCourseById`, `updateCourse` → courses | |
| 12 | `courses` | GET any; POST Admin | B name, sequence_order | `listCourses`, `createCourse` → courses | |
| 13 | `event-series/[id]/cancel-remaining` | POST Admin | P id | `cancelRemainingInSeries` → events, RPC | |
| 14 | `event-series` | POST Admin | B eventTypeId, talkId, target, dates, count | `createEventSeries` → RPC | **F-07** |
| 15 | `event-tasks-assignments/[id]/response` | POST any | P id; B status | `submitTaskAssignmentResponse` → RPC | assignee check in RPC |
| 16 | `event-tasks-assignments/[id]` | PATCH, DELETE L+ (owner) | P id; B assignee | `updateTaskAssignment`, `deleteTaskAssignment` → event_tasks_assignments, groups, members, RPC | assignee validated |
| 17 | `event-tasks-assignments/mine` | GET any | none | `listMyTaskAssignments` → assignments, event_tasks_assignments, events, tasks | self |
| 18 | `event-tasks-assignments` | GET any (can open event); POST L+ (owner) | Q event_id; B event_id, task_id, assignee | `listTaskAssignmentsForEventWithRefusals`, `createTaskAssignment` → event_tasks_assignments, events, tasks, RPC | FP-221 refusals correct |
| 19 | `event-types/[id]` | PATCH Admin | P id; B name, code, deleted_at | `updateEventType` → event_types | |
| 20 | `event-types` | GET any; POST Admin | B name, code | `listEventTypes`, `createEventType` → event_types | |
| 21 | `events/[id]/cancel` | POST L+ (owner) | P id | `cancelEvent` → events, RPC | |
| 22 | `events/[id]/convert-to-series` | POST Admin | P id; B frequency, mode, count, untilDate | `convertEventToSeries` → events, RPC | **F-07** |
| 23 | `events/[id]/publish` | POST L+ (owner) | P id | `publishEvent` → events | |
| 24 | `events/[id]/reminder-context` | GET any (can open) | P id | `getEventReminderContext` → events, talks, modules, courses | |
| 25 | `events/[id]/roster` | GET any (can open); `?view=admin` L+ | P id; Q view | `getEventRoster` → event_attendees, members, rsvps | F-12 (admin view lists removed placeholders) |
| 26 | `events/[id]` | GET any (can open); PATCH L+ (owner) | P id; B event fields | `getEventById`, `updateEvent` → events, members, RPC | patch field-whitelisted |
| 27 | `events/[id]/view` | POST any (can open) | P id; B version | `recordEventViewForCaller` → events, RPC | |
| 28 | `events/bulk-reassign-owner` | POST Admin | B outgoing, incoming owner ids | `bulkReassignEventOwner` → RPC | RPC not read |
| 29 | `events/mine` | GET any | none | `listEventsForMember` → event_attendees, events, members | self; role widens |
| 30 | `events/reassign-owner` | POST Admin | B eventId, newOwnerMemberId | `reassignEventOwner` → RPC | RPC not read |
| 31 | `events` | GET L+; POST L+ | Q limit, offset, eventTypeIds, month, status; B event fields | `listEvents`, `createEvent` → events, RPC | F-11 (NaN, unbounded status path) |
| 32 | `formation/progress` | GET any | Q member_id, course_id | `computeCourseProgress` → courses, modules, talks, talk_completions, members | scoped by tier |
| 33 | `groups/[id]/members` | GET **any** | P id | `getGroupMembers` → assignments, members | **F-02** |
| 34 | `groups/bulk-reassign-owner` | POST Admin | B outgoing, incoming owner ids | `bulkReassignGroupOwner` → RPC | RPC not read |
| 35 | `groups/reassign-owner` | POST Admin | B groupId, newOwnerMemberId | `reassignGroupOwner` → RPC | RPC not read |
| 36 | `groups` | GET any; POST L+; PATCH L+ (owner or Admin); DELETE Admin | Q id, includeDeleted; B name | `listGroups`, `getGroupById`, `createGroup`, `updateGroup`, `softDeleteGroup` → groups, RPC | |
| 37 | `invitations/[id]/revoke` | POST Admin | P id | `revokeInvitation` → invitations, RPC, Auth admin | tenant pre-check |
| 38 | `invitations` | GET, POST Admin | Q status; B email, role, groupId | `listInvitations`, `inviteMember` → invitations, role_catalog, tenants, Auth admin, mailer | **F-06** |
| 39 | `meeting-resources` | GET any | none | `listMeetingResources` → meeting_resources | |
| 40 | `members/[id]/pastoral-leader` | PUT Admin | P id; B leaderMemberId | `setPastoralLeader` → RPC | RPC not read |
| 41 | `members/me/acceptance` | GET, POST any | B confirmAdult, acceptTerms | `getAcceptanceRequired`, `recordAcceptance` → RPC | self |
| 42 | `members/me` | GET, PATCH, DELETE any (no gate) | B names, gender, maritalStatus | `getMyProfile`, `updateMyProfile`, `deleteOwnAccount` → members, assignments, RPC, Auth admin | self |
| 43 | `members/me/unavailability/[id]` | PATCH, DELETE any | P id; B dates | `updateMyUnavailability`, `deleteMyUnavailability` → member_unavailability_ranges | id + member + tenant |
| 44 | `members/me/unavailability` | GET, POST any | B dates | `listMyUnavailability`, `createMyUnavailability` → member_unavailability_ranges | self |
| 45 | `members` | GET **any**; POST, PATCH, DELETE Admin | Q id, includeDeleted; B userId, email, names, role, roleCatalogEntryId | `listMembers`, `getMemberById`, `createMember`, `updateMember`, `removeMember` → members, role_catalog, RPC, Auth admin | **F-02, F-10** |
| 46 | `members/unavailability` | GET L+ | Q memberId, startDate, endDate | `listUnavailabilityForAdmin` → member_unavailability_ranges, members | **F-05** |
| 47 | `modules/[id]` | GET any; PATCH Admin | P id | `getModuleById`, `updateModule` → modules | |
| 48 | `modules` | GET any; POST Admin | Q course_id; B course_id, name, sequence_order | `listModulesByCourse`, `createModule` → modules, courses | parent checked |
| 49 | `reports/attendance/matrix` | GET L+ | Q event_type_id[] | `getAttendanceMatrixByEventType` → event_attendees, attendance, … | scoped; F-08 |
| 50 | `reports/attendance/percentage` | GET L+ (COMMUNITY: Admin) | Q event_type_id[], dates, granularity | `getAttendancePercentage` → same | scoped; F-08 |
| 51 | `reports/attendance` | GET L+ | Q event_id, group_id, member_id, dates | `getAttendanceReport` → event_attendees, attendance, member_attendance_reports | scoped; F-08 |
| 52 | `reports/dashboard/default` | GET any | none | `getDefaultDashboardEvent` | attendee-limited |
| 53 | `reports/dashboard/event-types` | GET any | none | `getDashboardEventTypes` | attendee-limited |
| 54 | `reports/dashboard/events` | GET any | Q event_type_id | `getDashboardEventsForType` | attendee-limited |
| 55 | `reports/dashboard/stats` | GET any | Q event_id | `getDashboardStats` → events, event_attendees, attendance, rsvps, event_feedback | attendee-limited |
| 56 | `reports/rsvp` | GET L+ | Q event_id, group_id, member_id | `getRsvpReport` → event_attendees, rsvps | scoped; F-08 |
| 57 | `reports/rsvp/summary` | GET L+ | Q event_id, group_id, member_id | `getRsvpReportSummary` | scoped; F-08 |
| 58 | `role-catalog/[id]/reassign` | POST Admin | P id; B toEntryId | `reassignRoleCatalogEntryEntries` → RPC | tenant passed |
| 59 | `role-catalog/[id]` | PATCH Admin | P id; B name, deleted_at | `updateRoleCatalogEntry` → role_catalog | |
| 60 | `role-catalog` | GET any; POST Admin | Q includeDeleted; B name, tier | `listRoleCatalog`, `createRoleCatalogEntry` → role_catalog | |
| 61 | `rsvps` | POST any | B event_id, rsvp_status, rsvp_reason, guest_count | `submitRsvp` → event_attendees, events, RPC | F-12 (free text length) |
| 62 | `self-reports/pending` | GET any | none | `getPendingSelfReports` | self |
| 63 | `self-reports` | POST any | B event_id, status, reason, feedback, star_rating | `submitSelfReport` → event_attendees, events, RPC | F-12 |
| 64 | `talks/[id]` | GET any; PATCH Admin | P id | `getTalkById`, `updateTalk` → talks | |
| 65 | `talks` | GET any; POST Admin | Q module_id; B module_id, name, sequence_order | `listTalksByModule`, `createTalk` → talks, modules | parent checked |
| 66 | `tasks/[id]` | PATCH Admin | P id | `updateTask` → tasks | |
| 67 | `tasks/auto-assign` | POST L+ (owner) | B task_id, roster[], event_type_ids[] | `runTaskAutoAssign` → tasks, groups, members, event_types, RPC | validated; F-05 names in conflicts |
| 68 | `tasks/auto-assign/slots` | GET L+ (owner) | Q task_id, event_type_ids | `getTaskAutoAssignData` → tasks, events, event_tasks_assignments | |
| 69 | `tasks` | GET any; POST Admin | B name, flags | `listTasks`, `createTask` → tasks | |
| 70 | `tenant/settings` | GET **any**; PATCH Admin | B settings fields (whitelisted) | `getTenantSettings`, `updateTenantSettings` → tenants | F-12, F-06 |
