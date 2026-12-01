# DIP — FP-185 (Web): Privacy Policy, Terms of Service and Help & Support links in the web admin footer

### Not covered — deliberately excluded
- **The mobile half of FP-185.** Already merged (flockpulse-mobile PR #168). Do not touch the mobile repo.
- **Pages outside the admin shell:** `/admin/invite`, `/admin/mfa-enroll`, `/login`, `/register/*`, `/accept-terms`. Registration and the acceptance screen already link to the Terms and Privacy Policy. Joseph's 2026-11-18 decision on the ticket is "web admin: in the footer".
- **A link to the Delete account page.** Decided against (deletion exists under the profile / Edit Profile flow).
- **Any change to the legal pages themselves** (`/privacy`, `/terms`, `/support`), the site gate, billing, the API, or the database.
- **No migration, no new package, no environment variable.**

### Story Summary
Apple and Google require an easily accessible privacy-policy link inside the app, and Joseph decided the web admin should have the same three links as the phone for consistency. The web admin has no legal links today after sign-in. This adds one slim footer bar at the bottom of the admin shell (every page a signed-in Admin or Leader sees) with three links: Privacy Policy, Terms of Service, Help & Support. They open the public pages in a new tab.

### Repo Target
**Web (Next.js), `owgc-tech/flockpulse-web`.** Independent of the mobile app. Vercel deploys every merge to `dev` to `preview.flockpulse.ca`; the production site updates only when Joseph merges `dev` into `main` later.

### Grounding Check
Everything below was READ by Atlas on 2026-11-30 in flockpulse-web `origin/dev` at 3044b54 and Jira FP-185. **Re-verify each before coding; if one is wrong, say so in the PR description.**

- **G1 Jira FP-185 comments:** 2026-11-18 (Joseph): links in both apps to Privacy Policy, Terms of Service and Help & Support; web admin: in the footer; targets `/privacy`, `/terms`, `/support`. 2026-11-22: those URLs are live and verified. 2026-11-30: the mobile half merged (PR #168).
- **G2 `app/admin/(shell)/layout.tsx` (75 lines):** the layout returns `<div className="flex h-screen flex-col overflow-hidden bg-zinc-50 dark:bg-black">` containing (a) a `relative` div with `CommunityBanner` and the avatar menu, and (b) `<div className="flex flex-1 overflow-hidden">` with `<AdminSidebar role={role} />` and `<main className="flex-1 overflow-y-auto">{children}</main>`. There is no footer. This layout is the single shell for all pages under `app/admin/(shell)/` (audit-logs, community, event-types, events, groups, invitations, members, profile, reports, restore, roles, tasks, training, training-progress). `app/admin/invite` and `app/admin/mfa-enroll` sit outside the shell.
- **G3 Existing link style:** `src/features/legal/LegalCheckboxes.tsx` links to `/terms` and `/privacy` with `<a href="/terms" target="_blank" rel="noopener noreferrer" className="underline hover:text-zinc-900 dark:hover:text-zinc-100">` (plain relative hrefs, new tab). Reuse that pattern.
- **G4 Pages exist:** `app/privacy/page.tsx`, `app/terms/page.tsx`, `app/support/page.tsx`. `src/lib/site-gate.ts` has `GATE_PUBLIC_PATHS = ['/privacy','/terms','/support','/delete-account']`, and Joseph confirmed (2026-11-30) `FP_PUBLIC_LAUNCH` is true, so the pages are public.
- **G5 Admin components** live in `src/components/admin/` (`AdminSidebar.tsx`, `CommunityBanner.tsx`, `UserAvatarMenu.tsx`); `CommunityBanner` shows the Tailwind class conventions (zinc palette with `dark:` variants, `border-zinc-200 dark:border-zinc-800`, `bg-white dark:bg-zinc-950`).
- **G6 Test conventions:** web test scripts are standalone `tsx` scripts in `scripts/` (gitignored, force-added), e.g. `scripts/test-fp254-followup-login-link.ts`, `scripts/test-fp249-legal-pages.ts`. Atlas did not read them in full: read one first and copy its style (read the source files as text and assert on them).
- **Invariants:** nothing here touches tenant data, attendance, RSVP, formation, removal or billing. No API call. No new data. A plain server component with static links.

### Implementation Plan
1. **Verify G1-G6 first** (read the files named above).
2. **New component `src/components/admin/AdminFooter.tsx`:** a server component (no `'use client'`, no hooks). Exports `ADMIN_FOOTER_LINKS` (exact order and labels: `/privacy` "Privacy Policy", `/terms` "Terms of Service", `/support` "Help & Support") and the default component `AdminFooter`. It renders `<footer className="shrink-0 border-t border-zinc-200 bg-white px-6 py-2 dark:border-zinc-800 dark:bg-zinc-950" aria-label="Legal and support links">` containing a `<nav>` with the three links separated by spacing (not by "|" characters read aloud: use `flex flex-wrap items-center justify-center gap-x-6 gap-y-1`). Each link: `<a href=... target="_blank" rel="noopener noreferrer" className="text-xs text-zinc-600 underline hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100">`. Keep the footer to one line on desktop widths and wrap on narrow ones. No copyright text, no version text, no extra links.
3. **`app/admin/(shell)/layout.tsx`:** import `AdminFooter` and render `<AdminFooter />` as the LAST child of the outer `flex h-screen flex-col overflow-hidden` div, i.e. after the `flex flex-1 overflow-hidden` row, so the page content scrolls inside `<main>` and the footer stays visible at the bottom. No other change to the layout (auth checks, acceptance gate, banner, avatar menu, sidebar all untouched).
4. **Test `scripts/test-fp185-web-footer.ts`** (standalone `tsx`, force-added with `git add -f`): `ADMIN_FOOTER_LINKS` has exactly 3 entries with the exact hrefs, labels and order; `AdminFooter.tsx` source contains `target="_blank"`, `rel="noopener noreferrer"`, `aria-label`, and does not contain `'use client'`; `layout.tsx` imports `AdminFooter` and the `<AdminFooter />` tag appears after `<AdminSidebar` and after the `</main>` close; the auth redirect lines (`redirect('/login')`, `redirect('/accept-terms')`) are still present and unchanged in count.
5. **Run:** `npx tsc --noEmit`; `npm run lint` if the repo has it (report the result; do not fix unrelated warnings); every existing `scripts/test-*.ts` (baseline vs after); the new script; `npm run build` if it runs locally without secrets (if it cannot, say so).

### Files to Create/Modify
Create: `src/components/admin/AdminFooter.tsx`, `scripts/test-fp185-web-footer.ts`, `documentation/dips/DIP-FP-185-web.md`.
Modify: `app/admin/(shell)/layout.tsx` (one import and one JSX line).
Must stay untouched (show `git diff dev <branch> -- <file>` with zero output): `src/lib/site-gate.ts`, `app/privacy`, `app/terms`, `app/support`, `package.json`, `package-lock.json`, `supabase/migrations`, every other admin page.

### Migration Files (if applicable)
None.

### Branch Name
feature/FP-185-web-admin-footer

### Commit Message
FP-185: add Privacy Policy, Terms and Help & Support footer to the web admin

### Pull Request Description
Plain GitHub markdown, no widgets. Map each acceptance criterion to the behavior: three links to the public pages, visible at the bottom of every admin-shell page, open in a new tab, same labels and order as the mobile app. List deviations and state that the mobile half is already merged. State plainly what was NOT tested: a real browser at several widths, dark mode, how the footer looks with a very short window, the hosted preview. **Manual steps for Joseph (after the Vercel preview of `dev` is Ready):** (1) sign in to preview.flockpulse.ca as a Riverside Admin, open any admin page, see the footer at the bottom with the three links; (2) click each, expect the matching page in a new tab and the admin tab still open; (3) shrink the window to a narrow width, links wrap and stay readable; (4) switch the computer to dark mode, text is readable; (5) open a long page (members list) and confirm only the page scrolls, not the footer.

### Jira Linkage
- PDEEpicID: FP-170
- PDEStoryID: FP-185

### Stop Point
Save this DIP verbatim to documentation/dips/DIP-FP-185-web.md and do not append executor notes, observations, or any other content to that file after the initial save. Executor observations belong exclusively in the PR description. Branch off current dev and open the PR with gh pr create --base dev; quote the base in your report and do NOT stack it on any other branch. Do not apply any migration to a remote database and do not merge. Joseph merges manually; merging to `dev` deploys only to preview.flockpulse.ca.

Include full diffs for every file in your completion report per Section 5, rule 13, not a summary: the actual git diff or complete file for every file created or modified, including the new test script and the new component, with nothing elided. If the terminal cannot hold a file in one reply, print it in several replies rather than skipping it.
