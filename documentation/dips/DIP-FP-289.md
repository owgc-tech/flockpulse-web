### DIP — FP-289 (Web): Let revoke finish when the invitation's login is already gone

### Not covered — deliberately excluded
- `removeMember()` in `src/features/members/service.ts` (line 433) already has its own inline "login already gone" check. It is left untouched here to keep this bug fix small; switching it to the new shared helper can be a follow-up (no behavior change, so no urgency).
- The FP-276 launch-checklist note (do not carry PENDING invitations over when production is refreshed from dev) is an operations step, not code. Not in this DIP.
- No change to `revoke_invitation()` (SQL), the revoke API route, or the Invitations page. No migration.
- No mobile change (Admin invitations live only on web).

### Story Summary
An Admin pressing Revoke on a PENDING invitation gets "Failed to delete Auth user: User not found" when the invitation's login no longer exists (seen on production 2026-12-02 for two Riverside invitations whose logins were not copied over from fpdb-dev). `revokeInvitation()` deletes the login first and stops on ANY error, so the database revoke never runs and the stale PENDING invitation blocks re-inviting that email. The fix: when the login delete fails only because the login is already gone, treat it as done and carry on to `revoke_invitation()`. Every other Auth error still stops and leaves the invitation PENDING, which is the existing safe failure mode.

### Repo Target
Web (Next.js), `owgc-tech/flockpulse-web`. The invitation service and the revoke route live only here. No dependency on the mobile repo.

### Grounding Check
Verified this session by reading `dev` at d4c142a (merge of PR #282, 2026-12-10) and Jira FP-289 (no comments). Re-verify each item before changing anything; if any is wrong, say so in the PR description.
1. `src/features/invitations/invitation.service.ts`, `revokeInvitation()` starts at line 176. It loads the invitation (NOT_FOUND / NOT_PENDING early checks), then line 202 calls `db.auth.admin.deleteUser(invitation.auth_user_id)`, and lines 203–207 throw `DELETE_USER_FAILED` on any `deleteError`. Only after that, line 210 calls `db.rpc('revoke_invitation', { p_invitation_id, p_admin_member_id })`.
2. `app/api/invitations/[id]/revoke/route.ts` maps `DELETE_USER_FAILED` to a 502 and returns the JSON envelope `{ data: { id, status: 'REVOKED' } }` on success. It needs no change.
3. `supabase/migrations/20260629000021_revoke_invitation.sql`: `revoke_invitation()` is SECURITY DEFINER, locks the row `FOR UPDATE`, re-checks `status = 'PENDING'`, sets `REVOKED` + `responded_at`, and calls `write_audit_log(...)` exactly once. So the "audit entry written once" criterion is already met by keeping the single RPC call; no new audit write is added in TypeScript.
4. `supabase/migrations/20260629000019_invitations.sql` line 13: `auth_user_id UUID NOT NULL`; `InvitationRow.auth_user_id` is typed `string`.
5. Precedent: `removeMember()` in `src/features/members/service.ts` line 430–439 treats a delete error with `status === 404 || code === 'user_not_found'` as "login already gone, success". The new helper follows the same idea.
6. Inferred, not verified (no network test in this session): the Supabase Auth Admin API answers `deleteUser` for a missing login with HTTP 404 and error code `user_not_found` (message "User not found", which is what Joseph saw). Check the installed `@supabase/supabase-js` / `@supabase/auth-js` error types (`AuthError.status`, `AuthError.code`) before writing the helper.
7. Ordering rationale stays: login deleted (or confirmed already gone) BEFORE the database revoke. A login that does not exist cannot complete registration, so moving on to the revoke is safe.
8. Invariants: no attendance, RSVP, formation or removal rule is touched. Tenant scoping is unchanged (tenant comes from `ctx.tenantId` via `withAuth`; `getInvitationById(tenantId, …)` already scopes the read). No new table or function, so the cross-tenant trigger, atomic-write and API-only rules do not apply. No new error code is introduced.
9. No open PR touches these files (open PRs are only Dependabot #277, #278, #281). No earlier `DIP-FP-289.md` exists.
10. Repo rules (CLAUDE.md, FP-263): never use `.env.local`, never `npm run dev`; every test script calls `assertLocalDb()`; `scripts/` is gitignored, so the new test script is force-added.

### Implementation Plan
1. Branch `feature/FP-289-revoke-missing-login` off current `dev`. Save this DIP verbatim to `documentation/dips/DIP-FP-289.md` first.
2. Create `src/lib/auth/authUserNotFound.ts` with one pure exported function and no imports:
   ```ts
   // FP-289: true when a Supabase Auth Admin API error means the login is already gone.
   // The error code is the reliable signal; a bare 404 counts only when no code was sent.
   export function isAuthUserNotFound(
     error: { status?: number; code?: string } | null | undefined
   ): boolean {
     if (!error) return false;
     if (error.code) return error.code === 'user_not_found';
     return error.status === 404;
   }
   ```
3. In `revokeInvitation()` (`src/features/invitations/invitation.service.ts`), import the helper and change only the error branch after `deleteUser`: if `deleteError` is set and `isAuthUserNotFound(deleteError)` is true, continue to step 2; otherwise throw `DELETE_USER_FAILED` exactly as today. Update the Step 1 comment to say a login that is already gone counts as deleted (FP-289) and why that is safe. Do not reorder the steps. Do not log the email or any personal data.
4. Create `scripts/test-fp289-auth-user-gone.ts` (pure, no network, `assertLocalDb(undefined, { allowUnset: true })`, same PASS/FAIL style as `scripts/test-fp293.ts`):
   - passes (true): `{ status: 404, code: 'user_not_found' }`, `{ code: 'user_not_found' }`, `{ status: 404 }`.
   - fails (false): `null`, `undefined`, `{ status: 500 }`, `{ status: 401, code: 'not_admin' }`, `{ status: 404, code: 'something_else' }`, `{ status: 0 }`, `{ code: 'unexpected_failure' }`.
   - static source checks with `readFileSync`: `revokeInvitation` in `invitation.service.ts` calls `isAuthUserNotFound(`; `DELETE_USER_FAILED` is still thrown there; `revoke_invitation` is still called once in that function; `deleteUser(invitation.auth_user_id)` still appears before `rpc('revoke_invitation'`.
   - exit code 1 on any failure.
5. Run `npm run typecheck`, `npm run lint` (or at least eslint on the changed files) and `npx tsx scripts/test-fp289-auth-user-gone.ts`. Run nothing that reads `.env.local`.
6. Commit, push, `gh pr create --base dev`.

### Files to Create/Modify
- Create: `documentation/dips/DIP-FP-289.md` (this DIP, verbatim)
- Create: `src/lib/auth/authUserNotFound.ts`
- Modify: `src/features/invitations/invitation.service.ts` (`revokeInvitation()` error branch and its comment only)
- Create (force-add): `scripts/test-fp289-auth-user-gone.ts`
- Must stay untouched (show `git diff dev feature/FP-289-revoke-missing-login -- <file>` with zero output): `app/api/invitations/[id]/revoke/route.ts`, `src/features/members/service.ts`, `supabase/migrations/`

### Migration Files (if applicable)
None.

### Branch Name
feature/FP-289-revoke-missing-login

### Commit Message
FP-289: Let revoke finish when the invitation's login is already gone

### Pull Request Description
Plain GitHub markdown, no widgets:
- Before: revoking a PENDING invitation whose login no longer exists failed with "Failed to delete Auth user: User not found", and the invitation stayed PENDING (blocking a new invite to that email) unless someone ran SQL by hand.
- After: if the login is already gone, revoke carries on and the invitation becomes REVOKED. Any other Auth error still stops the revoke and leaves the invitation PENDING.
- Acceptance criteria, one line each: not-found continues to `revoke_invitation()`; other Auth errors still fail with `DELETE_USER_FAILED` and keep it PENDING; audit entry still written once by `revoke_invitation()` (no TypeScript audit write added); pure helper tested; no migration.
- Deviations from the DIP, with reasons (if any).
- Not tested: a real call to the Auth Admin API (hosted or local), the browser UI, concurrency. Say whether the local Supabase stack was used.
- Manual steps for Joseph after merge and Vercel Ready on `dev`: on fpdb-dev as an Admin, invite a test email; in the Supabase dashboard delete that test login under Authentication; press Revoke on the invitation; expected: it shows REVOKED with no error, and the audit log has one `revoke` entry for it. Then invite a second test email and revoke it normally; expected: REVOKED, login gone. Then invite the first email again; expected: the invite is sent.

### Jira Linkage
- PDEEpicID: FP-8
- PDEStoryID: FP-289

### Stop Point
Save this DIP verbatim to documentation/dips/DIP-FP-289.md and do not append executor notes, observations, or any other content to that file after the initial save. Executor observations belong exclusively in the PR description. Branch off current dev and open the PR with gh pr create --base dev; quote the base in your report and do NOT stack it on any other branch. Do not apply any migration to a remote database and do not merge: Joseph applies migrations after review, tests, and merges manually.

Include full diffs for every file in your completion report per Section 5, rule 13, not a summary.
