# DIP — FP-338 (Web): Leaders can send invitations and revoke their own invitations

## Not covered — deliberately excluded
- **Mobile:** no change. Joseph's decision is web only. Atlas listed the file names in `flockpulse-mobile` that contain "invite/invitation" and they look like event-roster code, not a member-invite flow, but Atlas did NOT read them. You do not need to check mobile for this DIP; just do not touch it.
- **No database change.** No migration. If you find you need one, STOP and report; do not write it.
- **No auto-assignment** of the invited member to the inviting Leader (Joseph's decision, 2026-12-29). An Admin assigns leaders as today.
- **No bulk invite.**
- **`GET /api/invitations` stays Admin-tier only.** The Invitations page reads the data through the service, not through this route.
- **Admin-tier behavior stays exactly as it is.** Admin tier can still invite any role into any group and revoke any invitation.
- **The invitee-name link to the member profile stays Admin-tier only** (the `canLinkProfile` argument of `invitationInvitee`).
- **No restriction on groups for Leaders** (Joseph chose to leave the group dropdown as is).
- **FP-331** (Invitations page redesign) stays open and is not part of this DIP.

## Story Summary
Today only Admin tier can send or revoke invitations (DIP-FP-114). Joseph wants division of labour: a Leader can send invitations and can revoke only the invitations that Leader sent. Decisions (Joseph, 2026-12-29, recorded in Jira FP-338): a Leader may invite **Member and Leader tier only** (Admin tier is refused on the server); the group dropdown stays for Leaders; Leaders keep seeing ALL invitations; only the Revoke button changes (own PENDING invitations only); the invited person is NOT assigned to the inviting Leader. Every new member still joins the "Everyone" system group by an existing trigger (migration 20260727000061), so a Leader who picks no group still gets Everyone.

## Repo Target
**Web (Next.js)**, repo `owgc-tech/flockpulse-web`. No dependency on the mobile repo. No migration, so there is no order between merge and any SQL.

## Grounding Check
Atlas read these on `origin/main` (commit f37f755) on 2026-12-29. **Re-verify each one first** and tell me in your PR description if anything differs.

- `app/api/invitations/route.ts`: `const requireAdmin = requireRole('ADMIN')`. `GET` and `POST` both use it. `POST` reads body `{ email, role, groupId }`, accepts `role` of `ADMIN|LEADER|MEMBER`, finds a `role_catalog` entry by `ROLE_LABELS[role]` or by tier, calls `inviteMember(ctx.tenantId, ctx.memberId, { email, roleCatalogEntryId, groupId, redirectTo })`. Error codes mapped: `DUPLICATE_INVITE` 409, `INVITE_FAILED` 502, `METADATA_WRITE_FAILED` 500, `EMAIL_SEND_FAILED` returns 201 with a warning.
- `app/api/invitations/[id]/revoke/route.ts`: `requireRole('ADMIN')`; calls `revokeInvitation(ctx.tenantId, ctx.memberId, id)`; maps `NOT_FOUND` 404, `NOT_PENDING` 409, `DELETE_USER_FAILED` 502, else `REVOKE_FAILED` 500.
- `app/admin/invite/actions.ts` (server action `sendInviteAction`): **this is what the invite form really uses, not the API route.** `getAdminContext(token)` returns null unless `isAdminTier(role)`. It calls `inviteMember(ctx.tenantId, ctx.memberId, { email, roleCatalogEntryId, groupId, redirectTo })` and maps `DUPLICATE_INVITE`, `INVITE_FAILED`, `NOT_FOUND` ("Invalid role selected"), `EMAIL_SEND_FAILED`.
- `app/admin/invite/page.tsx`: redirects to `/login` unless `isAdminTier(role)`. Loads `listGroups(tenantId)` and `listRoleCatalog(tenantId)` and passes both to `InviteForm`.
- `app/admin/invite/InviteForm.tsx`: client component; fields `email`, `roleCatalogEntryId` (a `<select>` over the `roleCatalog` prop, default first entry), `groupId`.
- `app/admin/(shell)/invitations/page.tsx`: allows `isLeaderTierOrAbove(role)`; `canManage = isAdminTier(role)`; "Send invite" link and Revoke only when `canManage`; calls `listInvitations(tenantId)`.
- `app/admin/(shell)/invitations/InvitationsTable.tsx`: prop `canManage`. It is used for (a) the Revoke button (card list and table), (b) the empty header cell for the actions column, (c) `invitationInvitee(inv, canManage)`, which decides whether the invitee name links to the member profile.
- `src/features/invitations/invitation.service.ts`: `inviteMember(tenantId, invitedByMemberId, input)` resolves the role entry with `getRoleCatalogEntryById(roleCatalogEntryId, tenantId)` (throws `NOT_FOUND` if missing or cross-tenant), then `role = roleEntry.tier`, then the duplicate check, then creates the Auth user, then writes metadata, then inserts the invitation, then sends the email. `revokeInvitation(tenantId, adminMemberId, invitationId)` loads the invitation by id AND tenant, `NOT_FOUND` if missing, `NOT_PENDING` if not pending, deletes the Auth user first, then calls the `revoke_invitation` RPC. `listInvitations(tenantId)` returns `keepInvitationEmailOnlyWhenPending(await listInvitationsWithNames(tenantId))`.
- `src/features/invitations/invitation.repository.ts`: `listInvitationsWithNames(tenantId)` maps each row to `InvitationDisplayRow` (resolves `inviter_name`, `group_name`, `role_display_name`, `member`); it does not expose `invited_by` as an id. `getInvitationById(tenantId, id)` returns the row including `invited_by`.
- `src/features/invitations/invitation.types.ts`: `InvitationRow.invited_by: string`; `InvitationDisplayRow` has no id of the inviter.
- `src/features/invitations/invitationEmail.ts`: `keepInvitationEmailOnlyWhenPending` returns `{ ...r, email: '' }` for non-pending rows, so a new field on the row is kept.
- `src/lib/auth/middleware.ts`: `requireRole(min)` is rank-based (ADMIN-tier synonyms = 3, LEADER and PASTORAL_LEADER = 2, MEMBER = 1) and returns `FORBIDDEN_ROLE` 403. `isAdminTier(role)`, `isLeaderTierOrAbove(role)`, `errorResponse(code, message, status)` exist. This file also imports server-only billing code, so **do not import it from a client component or from the new pure helper.**
- `src/features/role-catalog/role-catalog.types.ts`: `RoleCatalogEntryRow.tier` is a `RoleTier` (`ADMIN | LEADER | MEMBER` per migration 20260806000065, check constraint on `tier`).
- `supabase/migrations/20260629000021_revoke_invitation.sql`: `revoke_invitation(p_invitation_id, p_admin_member_id)` has **no role check**; it re-verifies `PENDING` with `FOR UPDATE` and calls `write_audit_log(..., p_admin_member_id, to_jsonb(row), NULL)`. So the owner check must live in the service layer. No migration is needed.
- `supabase/migrations/20261006000083_audit_ids_only_and_removed_member_text.sql`: `audit_redact_identifiers` keeps only `id, tenant_id, role, role_catalog_entry_id, group_id, invited_by, status, invited_at, responded_at` for entity `invitation`. **Atlas did NOT confirm that `write_audit_log` calls it.** Check this and say in the PR whether the revoke audit entry carries any email. If it does, do not fix it here; report it so Atlas can file a follow-up ticket.
- `supabase/migrations/20260727000061_everyone_system_group.sql`: trigger `trigger_add_new_member_to_everyone_group` (AFTER INSERT on `members`) adds every new member to the tenant's `EVERYONE` group. No later migration mentions it.
- Callers of `inviteMember` / `revokeInvitation` / `listInvitations`: Atlas found only `app/api/invitations/route.ts`, `app/api/invitations/[id]/revoke/route.ts`, `app/admin/invite/actions.ts`, and `app/admin/(shell)/invitations/page.tsx`. **Atlas did not check `scripts/test-fp3*.ts` for direct calls.** Run `grep -rn "inviteMember\|revokeInvitation\|listInvitations\|listInvitationsWithNames" app src scripts` first and update every caller.

Invariant check: tenant id always comes from the JWT (unchanged). Access is enforced in the API wrapper and service layer, not by RLS (FP-228). No cross-tenant table added. No multi-table write added. Canonical error code for a refused role or a refused revoke: `FORBIDDEN_SCOPE` (check Engineering Spec section 6 and tell me if the HTTP status there differs from 403). The invite endpoints return the standard JSON envelope as today.

## Implementation Plan
1. **New pure helper** `src/features/invitations/invitationPermissions.ts`. No imports from `middleware.ts` and no server-only imports (it must be safe to import anywhere). Export:
   - `LEADER_INVITABLE_TIERS = ['MEMBER', 'LEADER'] as const`
   - `canInviteTier(callerIsAdminTier: boolean, tier: string): boolean`: Admin tier may invite any tier; otherwise only the two tiers above. Any unknown tier string is refused for a non-Admin caller.
   - `canRevokeInvitation(input: { callerIsAdminTier: boolean; callerMemberId: string; invitedBy: string }): boolean`: Admin tier always; otherwise only when `invitedBy === callerMemberId`.
   - `filterRoleCatalogForInviter<T extends { tier: string }>(entries: T[], callerIsAdminTier: boolean): T[]`.
2. **Service** (`invitation.service.ts`):
   - `InviteMemberInput` gets a required `callerIsAdminTier: boolean`. In `inviteMember`, right after `roleEntry` is resolved and BEFORE the duplicate check and before any Auth user is created, if `!canInviteTier(callerIsAdminTier, roleEntry.tier)` throw an error with `code = 'FORBIDDEN_SCOPE'`.
   - `revokeInvitation(tenantId, actorMemberId, invitationId, callerIsAdminTier)`: after the `NOT_FOUND` check and before the `NOT_PENDING` check and before `deleteUser`, if `!canRevokeInvitation({ callerIsAdminTier, callerMemberId: actorMemberId, invitedBy: invitation.invited_by })` throw `code = 'FORBIDDEN_SCOPE'`. Rename the parameter `adminMemberId` to `actorMemberId` (it is passed to the RPC argument `p_admin_member_id`, which keeps its name).
   - `listInvitations(tenantId, viewerMemberId?: string)` passes `viewerMemberId` down.
3. **Repository + type**: `InvitationDisplayRow` gets `invited_by_me: boolean`. `listInvitationsWithNames(tenantId, viewerMemberId?)` sets `invited_by_me: viewerMemberId ? r.invited_by === viewerMemberId : false`. No member id is added to the row.
4. **API routes**:
   - `POST /api/invitations`: `requireRole('LEADER')`. Pass `callerIsAdminTier: isAdminTier(ctx.role)` to `inviteMember`. Map `FORBIDDEN_SCOPE` to `errorResponse('FORBIDDEN_SCOPE', 'You can invite Member and Leader roles only.', 403)`. `GET` keeps `requireRole('ADMIN')`; pass `ctx.memberId` to `listInvitations`.
   - `POST /api/invitations/[id]/revoke`: `requireRole('LEADER')`. Pass `isAdminTier(ctx.role)`. Map `FORBIDDEN_SCOPE` to 403 with the message "You can revoke only invitations you sent."
5. **Server action** (`actions.ts`): rename `getAdminContext` to `getInviterContext`; allow `isLeaderTierOrAbove(role)`; return `{ tenantId, memberId, callerIsAdminTier }`. Pass it to `inviteMember`. Map `FORBIDDEN_SCOPE` to `{ error: 'You can invite Member and Leader roles only.' }`. Update the comments that say Admin-tier only.
6. **Invite page** (`app/admin/invite/page.tsx`): allow `isLeaderTierOrAbove(role)`. Pass `filterRoleCatalogForInviter(roleCatalog, isAdminTier(role))` to the form. Groups unchanged. Update the stale comment. `InviteForm.tsx` should not need changes (verify; if you change it, say why).
7. **Invitations page + table**:
   - `page.tsx`: show "Send invite" for every viewer the page allows (it already requires Leader tier or above); keep `canManage = isAdminTier(role)` for the profile link; call `listInvitations(tenantId, memberId)`.
   - `InvitationsTable.tsx`: keep `canManage` as "Admin tier" for `invitationInvitee`. A row shows Revoke when `status === 'PENDING' && (canManage || inv.invited_by_me)`. Show the actions column (header cell and body cell) when `canManage` or any visible row has `invited_by_me`. Update the stale comment. Do not change the card layout, filters or text.
8. **Tests** (see Files). Run `npx tsc --noEmit` and every existing invitation script: `test-fp293.ts`, `test-fp318-invitation-invitee.ts`, `test-fp331-invitation-card.ts`, `test-fp289-auth-user-gone.ts`, plus any script the grep in the Grounding Check shows.

## Files to Create/Modify
Create:
- `src/features/invitations/invitationPermissions.ts`
- `scripts/test-fp338-leader-invitations.ts` (scripts are gitignored; force-add with `git add -f`). It must cover, at minimum: `canInviteTier` for Admin caller × {ADMIN, LEADER, MEMBER}, Leader caller × {ADMIN refused, LEADER ok, MEMBER ok, unknown refused}; `canRevokeInvitation` for Admin (own and others), Leader (own ok, other's refused), same-looking ids differing in case; `filterRoleCatalogForInviter` for both callers; the `invited_by_me` mapping (extract it into a small pure function in `invitationPermissions.ts` so it can be tested without a database).
- `documentation/dips/DIP-FP-338.md` (the saved copy of this DIP; see Stop Point).

Modify:
- `src/features/invitations/invitation.service.ts`
- `src/features/invitations/invitation.repository.ts`
- `src/features/invitations/invitation.types.ts`
- `app/api/invitations/route.ts`
- `app/api/invitations/[id]/revoke/route.ts`
- `app/admin/invite/actions.ts`
- `app/admin/invite/page.tsx`
- `app/admin/(shell)/invitations/page.tsx`
- `app/admin/(shell)/invitations/InvitationsTable.tsx`
- any script found by the caller grep that needs the new argument.

Must stay untouched (show `git diff dev <branch> -- <file>` with zero output): `supabase/` (everything), `src/lib/auth/middleware.ts`, `src/features/invitations/invitationInvitee.ts`, `src/features/invitations/invitationCard.ts`, `src/features/invitations/invitationEmail.ts`, `app/admin/invite/InviteForm.tsx` (unless step 6 says otherwise, with a reason).

## Migration Files (if applicable)
None. Do not create a migration. Do not apply anything to any database.

## Branch Name
feature/FP-338-leader-invitations

## Commit Message
FP-338: let Leaders send invitations and revoke their own

## Pull Request Description
Plain GitHub markdown. Map behavior to each acceptance criterion of FP-338 (1 to 9). List deviations from this DIP with reasons. State plainly what was NOT tested: a real browser, a real email send, the hosted database, concurrent revokes. Report what you found about the revoke audit entry and email. Manual steps for Joseph (web only, on the Vercel preview after merge to `dev`, using a Leader login and an Admin login; use an email alias you control such as `name+leadertest@gmail.com`, because sending creates a real login and sends a real email):
1. As Leader: Invitations page shows **Send invite**; open it; the role list shows no Admin-tier roles; the group list is there. Send an invite. Expected: success message, the invitation appears in the list as Pending, with Revoke on it.
2. As Leader: invitations sent by someone else show NO Revoke button; you still see all of them.
3. As Leader: revoke your own pending test invitation. Expected: it becomes Revoked.
4. As Admin: everything looks and works as before; Revoke shows on every pending invitation; the invitee name still links to the profile.
5. As Member: no Invitations page for invites and no invite page (unchanged).
Release: no migration. Merge to `dev`, wait for Vercel Ready, test on the preview, then the normal dev to main release.

## Jira Linkage
- PDEEpicID: FP-5
- PDEStoryID: FP-338

## Stop Point
Save this DIP verbatim to documentation/dips/DIP-FP-338.md and do not append executor notes, observations, or any other content to that file after the initial save. Executor observations belong exclusively in the PR description. Branch off current dev and open the PR with gh pr create --base dev; quote the base in your report and do NOT stack it on any other branch. Do not apply any migration to a remote database and do not merge: Joseph applies migrations after review, tests, and merges manually. Joseph will not run git commands or deploy scripts in this folder while you work.

Include full diffs for every file in your completion report per Section 5, rule 13, not a summary.
