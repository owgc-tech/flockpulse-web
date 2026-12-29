# DIP — FP-326 (Web): admin on phones, part 1 — navigation drawer and page frame

### Not covered — deliberately excluded
- Tables and page content: FP-327 and the table-scroll story. Do NOT touch any page under app/admin/(shell)/* other than layout.tsx.
- Desktop and tablet look (768 px and wider): must stay exactly as today.
- Login, accept-terms and public pages. The Expo mobile app. No migration, no API change.

### Story Summary
On a phone the admin shell shows the full 224 px sidebar beside the page, so the page is squeezed to about 166 px and the lower menu items cannot be reached. On screens narrower than 768 px (Tailwind md), replace the sidebar with a menu button that opens a drawer, give the page the full width, and size the page to the visible phone screen.

### Repo Target
Web (flockpulse-web) only.

### Grounding Check
Atlas read on dev (tip da180fc):
- app/admin/(shell)/layout.tsx returns <div className="flex h-screen flex-col overflow-hidden ..."> containing: a relative wrapper with CommunityBanner and UserAvatarMenu (absolute right-6 top-1/2 z-30), BillingNotice, then <div className="flex flex-1 overflow-hidden"> with <AdminSidebar role={role} /> and <main className="flex-1 overflow-y-auto">, then AdminFooter.
- src/components/admin/AdminSidebar.tsx ('use client', 180 lines) holds the NAV array, the per-role filtering (admin vs leader tier, label groups, Restore group), isActive() and the render, in <aside className="flex w-56 overflow-y-auto flex-shrink-0 flex-col border-r ...">. Links are plain <a href>. FP-319 added overflow-y-auto to the aside.
- CommunityBanner: sticky top-0 z-20 h-24 px-6, logo h-20 w-20, name text-[21px], tagline text-lg. UserAvatarMenu: button h-11 w-11; its dropdown is absolute right-0 w-72. AdminFooter: shrink-0, px-6 py-2.
- Atlas did NOT verify: the Tailwind version (whether h-dvh exists), whether any page relies on the sidebar being in the page flow, and that the viewport meta tag is present. Verify first.
RBAC invariant: which menu items a role can see MUST NOT change. Leader-tier must still not see adminOnly items.

### Implementation Plan
1. Re-read the three files above and check the Tailwind version and the rendered <meta name="viewport"> (it must be width=device-width, initial-scale=1; if absent, add it through the Next viewport export and say so).
2. Extract the nav data and the role filtering from AdminSidebar into a small pure module (for example src/components/admin/adminNav.ts) exporting NAV and a function that returns the filtered nav for a role, behavior identical to today. Extract isActive the same way if convenient.
3. Render the nav list from one shared component used twice: (a) the existing desktop <aside>, now hidden below md and unchanged from md up (hidden md:flex); (b) a drawer for below md.
4. Drawer (client component): a menu button shown only below md, placed at the left of the banner area; opens a panel that slides in from the left over the page with a backdrop. It lists every item with the same labels, active state and grouping. It closes when: a link is tapped, the backdrop is tapped, Escape is pressed, or the route changes. The panel scrolls inside itself (overflow-y-auto) and uses the dynamic viewport height so the last item is reachable with the browser bars showing. Accessibility: button has aria-label "Open menu", aria-expanded, aria-controls; panel is a nav landmark with aria-label; focus moves into the panel on open and returns to the button on close; the background does not scroll while it is open. Touch targets at least 44 px tall. Works in dark mode like the rest.
5. Page height: replace h-screen with h-dvh in layout.tsx, keeping h-screen as the fallback for browsers without dvh (for example a CSS rule or the Tailwind arbitrary form). Desktop must not change.
6. Banner on phones (below md only): shorter height (about 64 px), logo about 40 px, smaller padding, text sizes reduced, name and tagline truncate; the avatar button sits right-3; the menu button, name and avatar must not overlap at 320 px wide. md and up: byte-for-byte the same classes' effect as today.
7. Main area: no sidebar below md so main uses the full width. Do not change main's padding or any page. Footer stays; reduce its horizontal padding below md only if needed.
8. Pure-logic test scripts/test-fp326-admin-nav.ts (force-add; scripts/ is gitignored): for each role (admin tier, leader tier, member if it can reach the shell) the filtered nav equals the nav produced by the ORIGINAL logic (copy the old filter into the test as the reference); Leader never sees an adminOnly item; label groups with no visible children disappear; isActive cases including /admin/restore and the exact flag for /admin/tasks. Run tsc --noEmit, npm run build, and the existing report scripts (fp320-fp323, fp328, fp329). Say plainly that you could not test on a real phone or in a browser.

### Files to Create/Modify
- app/admin/(shell)/layout.tsx
- src/components/admin/AdminSidebar.tsx
- src/components/admin/adminNav.ts (new), src/components/admin/AdminNavDrawer.tsx (new)
- src/components/admin/CommunityBanner.tsx, UserAvatarMenu.tsx (responsive classes only)
- app/layout.tsx (only if the viewport tag is missing)
- scripts/test-fp326-admin-nav.ts, documentation/dips/DIP-FP-326.md
Nothing under app/admin/(shell)/ except layout.tsx. Show `git diff dev [branch] --` with zero output for every page file and for src/features/.

### Migration Files
None.

### Branch Name
feature/FP-326-admin-nav-drawer

### Commit Message
FP-326: phone navigation drawer and phone-sized admin frame

### Pull Request Description
Plain GitHub markdown. Map behavior to each acceptance criterion in FP-326. List deviations with reasons. State exactly what was NOT tested (real phones, browsers, dark mode, landscape). Include manual steps for Joseph on the dev preview: (1) iPhone Safari and Android Chrome, portrait: tap the menu button, scroll to the LAST menu item (Record Restorations for an admin) and open it; (2) the drawer closes on link tap, backdrop tap and the Back gesture; (3) turn the phone sideways and repeat; (4) the page now uses the full phone width; (5) desktop browser at full width looks exactly as before; (6) log in as a Leader and confirm admin-only items are absent in the drawer; (7) dark mode.

### Jira Linkage
- PDEEpicID: FP-170
- PDEStoryID: FP-326

### Stop Point
First action: save this DIP verbatim to documentation/dips/DIP-FP-326.md. Never append to it afterwards. Executor observations go only in the PR description. Branch off current dev; open the PR with `gh pr create --base dev`; quote the base in your report; do NOT stack. Do not apply any migration and do not merge. Joseph tests and merges manually. Include full diffs for every file in your completion report, not a summary. Joseph and Claude Code share one folder: do not run git or deploy commands in it until CC reports.
