# DIP — FP-301 (Web): Show/hide password button on every password field

## Not covered — deliberately excluded
- The phone app (separate DIP for CC-mobile, no dependency in either direction).
- Any change to validation, error messages, minimum length, redirects, password rules, server actions or API routes.
- Any new dependency. The web repo has no icon library (Atlas checked package.json); draw the icon as inline SVG.
- "Remember my choice". Every field starts hidden on every page load.
- Login page layout, branding, dark-mode palette beyond this one control.

## Story Summary
Joseph wants users to be able to see what they type in a password field: a small eye button inside the field that switches between hidden and visible. It goes on all nine password inputs on the web, using one shared component so behavior and accessibility are identical everywhere.

## Repo Target
Web (Next.js): owgc-tech/flockpulse-web. No dependency on the mobile repo.

## Grounding Check
VERIFIED by Atlas on web dev 0ae0cae (re-verify first; if anything is wrong, say so in the PR).
- All password inputs (git grep `type="password"` in app and src), 9 in 5 files:
  - app/login/LoginForm.tsx:43, id/name "password", UNCONTROLLED (server-action form via useActionState, read from FormData), autoComplete current-password.
  - app/register/founder/FounderRegistrationForm.tsx:117 and :127 (id password, confirmPassword), controlled, minLength 8, autoComplete new-password.
  - app/register/set-password/page.tsx:136 and :148 (id password, confirm), controlled, minLength 8.
  - app/reset-password/confirm/ResetConfirmForm.tsx:49 and :53 (id/name password, confirmPassword), minLength 8, autoComplete new-password.
  - app/admin/(shell)/profile/ChangePasswordForm.tsx:63 and :77 (id new-password, confirm-password), controlled; onChange also calls setSuccess(false) and must keep doing so.
- Each file defines its own inputClass (rounded-md border ... w-full, with dark: variants) and labelClass. The login, founder, reset and admin files are 'use client'; confirm that set-password/page.tsx is ('use client' is on line 1 per Atlas's grep).
- src/components has only admin/ and public/ folders; no shared input exists. No icon library in package.json.
- Existing tests touching these pages: scripts/test-fp102-web-admin-login.ts, test-fp254-followup-login-link.ts, test-fp265-reset-flow.ts (run them; they must still pass).
- Invariants: no attendance, formation, RBAC or tenant logic is touched. Passwords must never be logged, put in a URL, stored in state outside what the forms already do, or written to any data-* attribute.

## Implementation Plan
Bootstrap first: save this DIP verbatim to documentation/dips/DIP-FP-301.md before any change; never append to it. `git fetch`, branch feature/FP-301-password-show-hide off CURRENT origin/dev (quote the commit). Do NOT stack.
1. Create src/components/PasswordInput.tsx ('use client'). A wrapper `div` with `relative`, the `<input>` and a `<button>`.
   - Props: every standard input attribute except `type`, passed straight to the input (id, name, required, minLength, autoComplete, value, onChange, className, disabled, aria-*). Do not add or drop `name`/`value`/`onChange`; the component must work both controlled and uncontrolled.
   - Local state `visible`, initial false. The input's `type` is `visible ? 'text' : 'password'`. Changing only `type` on the same element must not remount it (same element, same position) so an uncontrolled value is kept.
   - The input gets inline `style={{ paddingRight: '2.5rem' }}` merged with any style prop, so the text never runs under the icon regardless of class order.
   - The button: `type="button"` (never submits the form), absolutely placed at the right inside the field, vertically centered, at least 32x32 px hit area, visible focus ring, hover colors for light and dark (`text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100`), `aria-label` "Show password" when hidden and "Hide password" when visible, `aria-pressed={visible}`, `aria-controls` the input id when an id is given. Keep it in the normal tab order right after the input. Icon: inline SVG eye when hidden, eye-with-slash when visible, `aria-hidden="true"`, `focusable="false"`.
   - Disabled input also disables the button.
2. Replace each of the 9 `<input type="password" …>` with `<PasswordInput …>` keeping every other attribute exactly as it is. Do not change labels, ids, names, classes, handlers or surrounding markup.
3. Add scripts/test-fp301-password-input.ts (plain tsx, no new dependency; scripts/ is gitignored so `git add -f`):
   - Render PasswordInput with react-dom/server: initial markup has `type="password"`, the passed id/name/required/minLength/autoComplete/value, a button with `type="button"`, `aria-label="Show password"`, `aria-pressed="false"`, and the icon is aria-hidden.
   - Source scan: no file under app/ or src/ contains `type="password"` except src/components/PasswordInput.tsx, and exactly 9 usages of `<PasswordInput` exist across the 5 files.
   - State clearly in the file header that the click toggle itself is not auto-tested (no DOM test framework) and is a manual step.
4. Run: `npx tsc --noEmit`; `npx next lint` or the repo's lint command on the changed files if one exists; `npx tsx scripts/test-fp301-password-input.ts`; `npx tsx scripts/test-fp102-web-admin-login.ts`, `scripts/test-fp254-followup-login-link.ts`, `scripts/test-fp265-reset-flow.ts`. Docs and CSS are not changed, so a full `next build` is only needed if tsc cannot catch a problem; run it once if your checkout allows it, otherwise say so.

## Files to Create/Modify
Create: documentation/dips/DIP-FP-301.md (verbatim, frozen); src/components/PasswordInput.tsx; scripts/test-fp301-password-input.ts.
Modify: app/login/LoginForm.tsx; app/register/founder/FounderRegistrationForm.tsx; app/register/set-password/page.tsx; app/reset-password/confirm/ResetConfirmForm.tsx; app/admin/(shell)/profile/ChangePasswordForm.tsx.
Must stay untouched (show empty `git diff dev [branch] --` for each): supabase/, app/api/, src/lib/, package.json, package-lock.json, content/legal/, documentation/legal/.

## Migration Files
None. Do not apply anything to a database.

## Branch Name
feature/FP-301-password-show-hide

## Commit Message
FP-301: add a show/hide password button to every web password field

## Pull Request Description
Plain GitHub markdown. Map behavior to the acceptance criteria: (1) every password field has one eye button inside it; (2) fields start hidden; (3) button toggles without losing what was typed; (4) button has a text label and pressed state for screen readers; (5) the button never submits the form; (6) no change to validation or submission. State what was NOT tested: real browsers, password managers, dark mode on a screen, mobile browsers. Manual steps for Joseph on preview.flockpulse.ca after merge and Vercel Ready: /login; /register/founder; /admin/profile (change password); /reset-password/confirm and /register/set-password need a real link (use a dev reset email and a dev invitation). On each: field starts hidden; click the eye, the text shows, click again, it hides; type some text first, toggle, the text is still there; press Enter in the field and the form still submits; browser autofill/password manager still fills; check dark mode and a narrow window.

## Jira Linkage
- PDEEpicID: FP-5
- PDEStoryID: FP-301

## Stop Point
Save this DIP verbatim to documentation/dips/DIP-FP-301.md and do not append executor notes, observations, or any other content to that file after the initial save. Executor observations belong exclusively in the PR description. Branch off current dev and open the PR with gh pr create --base dev; quote the base in your report and do NOT stack it on any other branch. There is no migration; do not apply anything to a database; do not merge: Joseph tests and merges manually.

Include full diffs for every file in your completion report per Section 5, rule 13, not a summary.
