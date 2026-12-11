### DIP — FP-318 (Web): Invitations page shows member names on accepted rows, no emails on revoked rows

### Not covered — deliberately excluded
- No migration and no SQL. `remove_member()` keeps writing `deleted-<member id>@deleted.invalid` into invitation rows; this change only stops that value from leaving the server. Existing rows are not rewritten.
- No change to who can open the page or call the API: the page stays Leader-tier and above (read-only below Admin), `GET /api/invitations` stays Admin-only, Send invite and Revoke stay Admin-only.
- No change to pending rows: the invited email stays visible, as today.
- No change to the member profile page or its Admin-only guard. Leader-tier viewers get the name as plain text, no link.
- Mobile: no change. flockpulse-mobile has no invitations screen and never calls `/api/invitations` (only hit for "invitation" is a comment in `src/features/events/types.ts` about event invitations).
- `documentation/legal/DATA-INVENTORY.md` is not edited here (its invitations row says "Admin"; the page has also been Leader-readable since FP-114). Flag for the next legal-docs pass, not this story.

### Story Summary
On the web Invitations page, accepted rows show the word "Joined" in the Email column (FP-293 blanked accepted emails and the table printed "Joined" in their place), so Admins cannot tell who accepted. Revoked rows show whatever is in `invitations.email`: the real email for an invite an Admin revoked, or the `deleted-<member id>@deleted.invalid` placeholder when the person was later removed (removal rewrites every invitation row for that person and revokes pending ones). Joseph decided on Dec 11, 2026: accepted rows show the member's first and last name, revoked rows show no email, pending rows keep the email.

After this change the first column is headed "Invitee" and shows, per row:
- Pending: the invited email (unchanged).
- Accepted, member still active: the member's name (`memberDisplayName`), linked to `/admin/members/<id>/edit` for Admin-tier viewers only; plain text for Leader-tier viewers.
- Accepted, member since removed (or no member row matches): "Removed member", muted, no link.
- Revoked: "Not joined", muted. The Status badge already says Revoked; "Not joined" says this invitation was never used.

Decisions, with reasons:
- (a) Blank the email on the server for every status except PENDING, not just in the UI. Today the revoked rows' emails (real or placeholder) reach the browser in the page's server payload and in `GET /api/invitations`. The existing FP-293 helper `blankAcceptedInvitationEmail` becomes `keepInvitationEmailOnlyWhenPending` and is the single place this rule lives.
- (b) Match an accepted invitation to its member on `members.user_id = invitations.auth_user_id` within the tenant, active members only (`deleted_at IS NULL`). Registration creates the member with `user_id = auth.uid()` from the invitation's own auth user (`complete_registration`, migration 090), so this is exact. A removed member never matches: `deleted_at` is set, and migration 087's login-unlink step later nulls `user_id`. So "Removed member" falls out of "no active match", with no name ever loaded for removed people.
- (c) No new visibility for Leaders. Leader-tier and above already get every active member's `id, first_name, last_name` from `GET /api/members` (`requireLeader`, shaped by `shapeMemberForViewer`), and already see inviter names on this page. Removed members' names are not loaded at all. Leaders lose revoked emails, which narrows what they see.
- (d) Only `member.id` and the display name go to the browser. No email, `user_id` or `auth_user_id` is added to the row.

### Repo Target
Web (Next.js), `owgc-tech/flockpulse-web`. App code and one pure test script.

### Grounding Check
Verified this session by reading `dev` at 42eaf70 (merge of PR #287, FP-316, 2026-12-11), Jira FP-318 (Story, To Do, no parent, no comments) and Joseph's screenshot (production, Dec 11). Re-verify each item before changing anything; if any is wrong, say so in the PR description.
1. `app/admin/(shell)/invitations/InvitationsTable.tsx` line 120 renders `{inv.status === 'ACCEPTED' ? 'Joined' : inv.email}`; the header (line ~107) is "Email". `handleRevoke(inv.id, inv.email)` uses the email only in the confirm dialog, and the Revoke button shows only for PENDING rows. After a revoke the row's status is set to REVOKED in client state; the email stays in state.
2. `app/admin/(shell)/invitations/page.tsx`: Server Component; allows `isLeaderTierOrAbove(role)`; `canManage = isAdminTier(role)`; calls `listInvitations(tenantId)` from `invitation.service.ts` and passes all rows to the client component.
3. `src/features/invitations/invitation.service.ts` line 172: `listInvitations()` returns `blankAcceptedInvitationEmail(await listInvitationsWithNames(tenantId))`. `src/features/invitations/invitationEmail.ts` blanks the email to `''` for ACCEPTED only; PENDING and REVOKED keep it.
4. `src/features/invitations/invitation.repository.ts` `listInvitationsWithNames()` (line 56): service-role client, selects `INVITATION_COLS` (includes `auth_user_id`) for the tenant, resolves group names and inviter names (`members.first_name/last_name` by `invited_by`), maps to `InvitationDisplayRow` (`id, email, role, role_display_name, status, group_name, inviter_name, invited_at, responded_at`). No `auth_user_id` leaves this function.
5. `app/api/invitations/route.ts` GET: `requireRole('ADMIN')`, returns `listInvitations()` rows, optional `?status=` filter. No UI caller in web; mobile does not call it.
6. Placeholder source: `remove_member()` (latest in `20261121000091_drop_birthdate.sql`) sets `v_placeholder := 'deleted-' || p_member_id || '@deleted.invalid'` and updates every invitation row for that person (match on `auth_user_id`, or the original email in the tenant) to that email, turning PENDING into REVOKED. So the same uuid on five revoked rows in the screenshot is one removed member's id, invited several times. Accepted rows for that person keep ACCEPTED and get the placeholder too (hidden today by FP-293).
7. Member link: `members.user_id` is set from `auth.uid()` in `complete_registration` (migration 090), which also sets the matching invitation to ACCEPTED. `members.user_id` is UNIQUE and nullable only once `deleted_at` is set (migration 087 constraint `members_user_id_required_when_active`).
8. Member profile route: `/admin/members/[id]/edit` (Admin-tier only, redirects removed members to `/admin/members`); the Members list (`MembersTable.tsx` line 32) opens it on row click. `src/features/members/memberDisplay.ts` `memberDisplayName()` is the one client-safe name builder (never falls back to an email).
9. Leader visibility: `GET /api/members` list is `requireLeader`; non-Admin roles get only `id, first_name, last_name` of active members (`shapeMemberForViewer`). The Members page itself is Admin-only.
10. Tests: `scripts/test-fp293.ts` (pure, `assertLocalDb(undefined, { allowUnset: true })`) imports `blankAcceptedInvitationEmail` (line 10) and checks lines 57–66, including `REVOKED unchanged` (line 66), which this story deliberately reverses. No other file imports `blankAcceptedInvitationEmail`. `scripts/` is gitignored (force-add); `scripts/test-fp263-local-guard.ts` requires `assertLocalDb(` in every tracked test script.
11. No open PR touches these files (open PRs are Dependabot #277, #278, #281). No earlier `DIP-FP-318.md` exists. No migration needed; next free number stays 096.
12. Repo rules (CLAUDE.md, FP-263): never read or source `.env.local`, never `npm run dev`, every test script calls `assertLocalDb()` before connecting, never apply migrations or SQL to a hosted project. AGENTS.md: check `node_modules/next/dist/docs/` before using a Next.js API that may have changed (this change uses only a plain `<a href>`).

### Implementation Plan
1. Branch `feature/FP-318-invitation-names` off current `dev`. Save this DIP verbatim to `documentation/dips/DIP-FP-318.md` first.
2. `src/features/invitations/invitation.types.ts`: add to `InvitationDisplayRow` one field, `member: { id: string; name: string } | null;` with a comment: set only for ACCEPTED rows whose member is still active; never carries an email or login id (FP-318). Keep `email: string` (now `''` for every non-PENDING row).
3. `src/features/invitations/invitationEmail.ts`: rename `blankAcceptedInvitationEmail` to `keepInvitationEmailOnlyWhenPending`; it returns rows with `email: ''` for every status other than `'PENDING'` and does not mutate input. Update the header comment (FP-293, extended by FP-318: revoked rows, including removal placeholders, show no email).
4. `src/features/invitations/invitation.repository.ts` `listInvitationsWithNames()`:
   - collect `auth_user_id` of ACCEPTED rows (deduplicated, non-empty);
   - in the existing `Promise.all`, add a third query when that list is non-empty: `db.from('members').select('id, user_id, first_name, last_name').eq('tenant_id', tenantId).in('user_id', ids).is('deleted_at', null)`; throw on error like the other two;
   - build `Map<user_id, { id, name: memberDisplayName(m) }>`;
   - in the row mapping set `member: r.status === 'ACCEPTED' ? (acceptedMap.get(r.auth_user_id) ?? null) : null`.
5. `src/features/invitations/invitation.service.ts`: `listInvitations()` calls `keepInvitationEmailOnlyWhenPending(...)`; comment cites FP-293 and FP-318.
6. New `src/features/invitations/invitationInvitee.ts` (pure, no imports, client-safe): `invitationInvitee(row: { status; email; member }, canLinkProfile: boolean): { text: string; href: string | null; muted: boolean }`:
   - PENDING → `{ text: row.email, href: null, muted: false }`;
   - ACCEPTED with member → `{ text: member.name, href: canLinkProfile ? '/admin/members/' + member.id + '/edit' : null, muted: false }`;
   - ACCEPTED without member → `{ text: 'Removed member', href: null, muted: true }`;
   - REVOKED, and any unknown status → `{ text: 'Not joined', href: null, muted: true }`. It never returns an email for a non-PENDING row, even if one is passed in.
7. `app/admin/(shell)/invitations/InvitationsTable.tsx`:
   - header "Email" → "Invitee";
   - the first cell renders `invitationInvitee(inv, canManage)`: an `<a href>` with `underline-offset-2 hover:underline` when `href` is set, else plain text; muted rows use `text-zinc-500 dark:text-zinc-400`;
   - the revoke confirm dialog keeps using `inv.email` (PENDING rows only, unchanged).
8. Tests: new `scripts/test-fp318-invitation-invitee.ts` (pure, `assertLocalDb(undefined, { allowUnset: true })`, force-added) covering:
   - `keepInvitationEmailOnlyWhenPending`: PENDING keeps email; ACCEPTED, REVOKED (real email) and REVOKED (placeholder) become `''`; input not mutated;
   - `invitationInvitee` for the four row types, each with `canLinkProfile` true and false: pending shows the email; accepted-active shows the name, link only when true, link is `/admin/members/<id>/edit`; accepted-removed shows "Removed member", no link; revoked shows "Not joined" even when an email or placeholder is passed; no result text contains `@` for a non-PENDING row;
   - source scans: `listInvitations()` in the service calls `keepInvitationEmailOnlyWhenPending`; the members lookup in `listInvitationsWithNames()` filters `tenant_id`, `deleted_at` (is null) and selects no `email`; `InvitationsTable.tsx` no longer contains `'Joined'`, contains `Invitee`, and renders the first cell through `invitationInvitee(`; `InvitationDisplayRow` declares no `auth_user_id` or `user_id`.
   Update `scripts/test-fp293.ts` (force-add): import and call `keepInvitationEmailOnlyWhenPending`; `REVOKED unchanged` becomes `REVOKED email -> empty string (FP-318)`; the other three checks stay.
9. Run, with `NEXT_PUBLIC_SUPABASE_URL` unset and no `.env*` file read: `npx tsx scripts/test-fp318-invitation-invitee.ts`, `npx tsx scripts/test-fp293.ts`, `npx tsx scripts/test-fp263-local-guard.ts`; then `npm run typecheck`, `npm run lint` (or `npx eslint` on the changed files if the full lint is slow), and `npm run build` if it runs without env secrets (if it needs them, skip and say so; CI builds).
10. Commit with the message below, force-adding the two scripts. Push and open the PR with `gh pr create --base dev` (or the REST equivalent).

### Files to Create/Modify
- Create `documentation/dips/DIP-FP-318.md` (this DIP, verbatim, frozen after the first save).
- Create `src/features/invitations/invitationInvitee.ts`.
- Modify `src/features/invitations/invitation.types.ts`, `invitationEmail.ts`, `invitation.repository.ts`, `invitation.service.ts`.
- Modify `app/admin/(shell)/invitations/InvitationsTable.tsx`.
- Create `scripts/test-fp318-invitation-invitee.ts` (force-add); modify `scripts/test-fp293.ts` (force-add).
- Must stay untouched (zero-output `git diff dev [branch] -- <file>`): `app/admin/(shell)/invitations/page.tsx`, `app/api/invitations/route.ts`, `app/api/invitations/[id]/revoke/route.ts`, `supabase/migrations/`, `scripts/lib/assert-local-db.ts`, `scripts/test-fp263-local-guard.ts`.

### Migration Files (if applicable)
None.

### Branch Name
feature/FP-318-invitation-names

### Commit Message
FP-318: Show member names on accepted invitations, no emails on revoked ones

### Pull Request Description
Plain GitHub markdown. Include:
- Before / After: before, accepted rows said "Joined" and revoked rows showed a real email or a `deleted-…@deleted.invalid` placeholder; after, the column is "Invitee", accepted rows show the member's name (linked for Admins), removed members show "Removed member", revoked rows show "Not joined", pending rows keep the email, and no non-pending email reaches the browser or the API.
- Why the email rule moved fully to the server, and why Leaders gain nothing (decisions a and c, one sentence each).
- Run output of step 9 and the zero-output `git diff` for the untouched files.
- Deviations from this DIP, with reasons.
- Not tested: the page against a real database (no local Supabase here), Windows.
- Manual steps for Joseph on preview.flockpulse.ca (dev data), as Admin and as a Leader:
  1. Open Invitations. Accepted rows show a name; as Admin the name opens that member's edit page; as Leader it is plain text.
  2. An accepted row for a removed member shows "Removed member".
  3. Revoked rows show "Not joined" and no email or placeholder.
  4. Pending rows still show the email; Revoke still works and the row then shows "Not joined".

### Jira Linkage
- PDEEpicID: none on the ticket
- PDEStoryID: FP-318

### Stop Point
Save this DIP verbatim to documentation/dips/DIP-FP-318.md and do not append executor notes, observations, or any other content to that file after the initial save. Executor observations belong exclusively in the PR description. Branch off current dev and open the PR with gh pr create --base dev; quote the base in your report and do NOT stack it on any other branch. Do not apply any migration to a remote database and do not merge: Joseph applies migrations after review, tests, and merges manually.

Include full diffs for every file in your completion report per Section 5, rule 13, not a summary.
