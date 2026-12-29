# DIP — FP-331 (Web): admin on phones and small screens — Invitations page

### Not covered — deliberately excluded
- Any other page or table (FP-327 and the table-scroll story). Do NOT touch the shell, sidebar, banner or drawer (FP-326, FP-330).
- The Send invite page (/admin/invite) and the API routes. No change to who sees the Revoke button, to the confirm dialog text, or to what Revoke does.
- No migration, no new field, no change to src/features/invitations/*.

### Story Summary
The Invitations table has 7 columns, plus an actions column (Revoke) for managers, inside a box with overflow-hidden. It is too wide for the box on a phone and on a laptop: on a laptop the box is exactly 896 px wide (max-w-4xl) and the "Revoke" button is cut off; on a phone Status is cut mid-word and Invited by, Invited, Responded and the actions cannot be reached, and sideways swiping does nothing. Fix: below 1280 px (Tailwind xl) show each invitation as a card with everything the table shows; from 1280 px up show the table in a wider box that scrolls sideways instead of cutting off.

### Repo Target
Web (flockpulse-web) only.

### Grounding Check
Atlas read on dev (tip 18b7592, includes FP-326):
- app/admin/(shell)/invitations/InvitationsTable.tsx ('use client', 167 lines). Props: initialInvitations, token, tenantName, canManage (Admin tier). Status filter buttons "All / Pending / Accepted / Revoked" in <div className="flex gap-2"> (no wrap). The table is inside <div className="overflow-hidden rounded-xl border ..."> with <table className="w-full text-sm">. Columns: Invitee, Role, Group, Status, Invited by, Invited, Responded, plus an empty header cell when canManage. Row values: invitee via invitationInvitee(inv, canManage) (FP-318: name when accepted, email only while pending, optional href, muted flag); role = inv.role_display_name; group = inv.group_name ?? '—'; status badge with STATUS_LABELS and STATUS_CLASSES; inviter = inv.inviter_name; invited = new Date(inv.invited_at).toLocaleDateString(); responded = inv.responded_at ? toLocaleDateString : '—'. The only action: a Revoke button, only when canManage and status === 'PENDING', calling handleRevoke(id, email), which uses confirm(...) and POST /api/invitations/{id}/revoke, with revoking and isPending state.
- page.tsx: <div className="px-6 py-8"> then <div className="mx-auto max-w-4xl"> (896 px), a header row (title + "Send invite" link for canManage) in flex items-center justify-between.
- Evidence from Joseph's screenshots (2026-12-29): on a laptop (window about 1620 px wide) the table box is exactly 896 px wide and the Revoke button on a Pending row is cut off; on an iPhone (portrait) Status is cut ("Accepte") and later columns are unreachable. In the laptop screenshot the content box also sits about 140 px to the right of the centre of the main area, with a wide empty band on its left (cause unknown).
- Atlas did NOT verify: why the box is off-centre, that FP-326's drawer reaches every item on a phone, the real invitation counts, or the look between 768 and 1280 px.
Re-verify first. If a claim is wrong, say so in the PR description. No role or RBAC rule may change: Leader-tier stays read-only (canManage false = no Revoke).

### Implementation Plan
1. Re-read both files and the shell layout (app/admin/(shell)/layout.tsx).
2. Pure helper (for example src/features/invitations/invitationCard.ts, no server imports) that, for one InvitationDisplayRow, returns the labelled lines a card shows: Role, Group, Invited by, Invited, Responded, with EXACTLY the table's fallbacks and date formatting ('—' for no group, '—' for not responded). Do not change the table output.
3. In InvitationsTable.tsx render two views of the same `visible` list: a card list below xl (xl:hidden) and the existing table from xl up (hidden xl:block). One data source, no duplicated state.
4. Card: rounded border box like the table box. Top line: the invitee (same invitationInvitee text, same link and muted rules; long emails wrap or break) and the status badge. Below: Role, Group, Invited by, Invited, Responded as label/value pairs. For canManage and status PENDING: the Revoke button at the bottom of the card, clearly separate, at least 44 px tall, with the same handleRevoke, disabled and "Revoking…" states. Dark mode like the rest.
5. Table view (xl and up): the box uses overflow-x-auto instead of overflow-hidden (keep the rounded border), so a table wider than the box scrolls sideways instead of being cut off. Add whitespace-nowrap to the actions cell so Revoke never wraps or is cut. In page.tsx change the content width for this page from max-w-4xl to max-w-6xl (1152 px).
6. Filter buttons: allow wrapping (flex-wrap) so they never overflow a 320 px screen. page.tsx header: let the title and "Send invite" wrap on narrow screens (flex-wrap, gap); page padding px-4 on phones, px-6 from md. Desktop look otherwise unchanged.
7. Report only: find out why the content box sits about 140 px right of the centre in Joseph's laptop screenshot (check the shell layout and the FP-326 changes; compare against dev before FP-326 if needed). Put the finding in the PR description. Do not change anything outside the Invitations files unless Joseph agrees.
8. Test script scripts/test-fp331-invitation-card.ts (force-add; scripts/ is gitignored): the helper's lines for pending, accepted, revoked, no group, no responded date, a removed member; fallbacks equal the table's. Run tsc --noEmit, npm run build, and the existing scripts (fp320-fp323, fp326, fp328, fp329). State plainly what you could not test (real phone, browser, dark mode, Revoke against a database).

### Files to Create/Modify
- app/admin/(shell)/invitations/InvitationsTable.tsx
- app/admin/(shell)/invitations/page.tsx
- src/features/invitations/invitationCard.ts (new, pure)
- scripts/test-fp331-invitation-card.ts, documentation/dips/DIP-FP-331.md
Nothing else. Show `git diff dev [branch] --` with zero output for src/features/invitations/invitation.service.ts, invitationInvitee.ts, every API route and app/admin/(shell)/layout.tsx.

### Migration Files
None.

### Branch Name
feature/FP-331-invitations-phone

### Commit Message
FP-331: invitations page cards on small screens, table no longer clipped

### Pull Request Description
Plain GitHub markdown. Map behavior to each acceptance criterion in FP-331. List deviations with reasons. Report the off-centre finding. State what was NOT tested (real phones, browsers, dark mode, Revoke against the hosted database). Manual steps for Joseph on the dev preview: (1) iPhone portrait: every invitation is a card with invitee, role, group, status, invited by, invited and responded, nothing cut off; (2) as an Admin, a Pending card has a Revoke button; tap it, see the confirm, and the card becomes Revoked; (3) the filters wrap and work; (4) a desktop window about 1000 px wide shows cards; (5) a window of 1400 px or wider shows the table with the Revoke button fully visible on a Pending row; (6) log in as a Leader and confirm no Revoke; (7) dark mode.

### Jira Linkage
- PDEEpicID: FP-170
- PDEStoryID: FP-331

### Stop Point
First action: save this DIP verbatim to documentation/dips/DIP-FP-331.md. Never append to it afterwards. Executor observations go only in the PR description. Branch off current dev; open the PR with `gh pr create --base dev`; quote the base in your report; do NOT stack. Do not apply any migration and do not merge. Joseph tests and merges manually. Include full diffs for every file in your completion report, not a summary. Joseph and Claude Code share one folder: do not run git or deploy commands in it until CC reports.
