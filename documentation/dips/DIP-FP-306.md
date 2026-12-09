# DIP — FP-306 (Web): store links on the Registration-complete screen

### Not covered — deliberately excluded
- The OWGC invitation email wording. It is stored text in tenants.invite_email_body, edited by Joseph in Community Settings. No code, no migration.
- DEFAULT_INVITE_BODY in src/features/invitations/invitation.service.ts: do NOT change it. Whether new communities' default text should carry store links is a product decision, left for a later ticket.
- Mobile repo: unaffected.
- Any migration, API route, or database change.

### Story Summary
Today the Registration-complete screen says non-Admin people should wait for "an invitation to install the mobile app", and tells Admins to "Download the FlockPulse app" with no link. The apps are going public on both stores. After this change both groups see working App Store and Google Play links, with accurate next-step wording.

### Repo Target
Web (Next.js), repo owgc-tech/flockpulse-web. No dependency on the mobile repo. DO NOT MERGE until Joseph confirms both store pages are live and the links open on a phone (see Pull Request Description).

### Grounding Check
Verified by Atlas this session (web checkout at 991681f, detached HEAD; Atlas could not confirm that is current dev, so re-verify first):
- app/register/complete/CompleteProfileForm.tsx, success state (lines ~83-115): Admin branch says "Download the FlockPulse app to get started. Your login email is the address your invitation was sent to." with no link. Other-roles branch says "You're all set. Your admin will follow up separately with an invitation to install the FlockPulse mobile app — watch for that message at the email address your invitation was sent to." The comment above it cites DIP-FP-201-web (no public store link existed then). The login button logic uses showContinueToLogin(role) and must stay as is.
- src/features/registration/registration-complete.ts: pure, import-free helper file (exports showContinueToLogin only). It must stay import-free so the client component does not pull in server-only code.
- Existing test pattern: scripts/test-fp254-followup-login-link.ts. The scripts/ folder is gitignored, so force-add the new test (git add -f).
- Package name com.jwpunzalan.flockpulsemobile is the iOS bundleIdentifier and Android package in the mobile repo's app.json.
- NOT verified by Atlas: the Apple numeric ID 6799501376 (from Joseph's App Store Connect, via session notes). The store URLs below have not been opened on a device.
- Invariant domain rules: not touched. No tenant, RBAC, attendance, or formation logic is involved. No migration, so cross-tenant, atomicity and API-only rules do not apply. No new error codes.
Re-verify all of the above first; if anything differs, stop and report.

### Implementation Plan
1. In src/features/registration/registration-complete.ts (keep it import-free) add:
   - export const APP_STORE_URL = 'https://apps.apple.com/app/id6799501376';
   - export const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=com.jwpunzalan.flockpulsemobile';
   - export const STORE_LINKS: ReadonlyArray<{ platform: 'ios' | 'android'; label: string; url: string }> with labels 'Download on the App Store' and 'Get it on Google Play'.
2. In CompleteProfileForm.tsx success state:
   - Admin branch: keep the login button and the existing sentence; add the two store links below it.
   - Other-roles branch: replace the "Your admin will follow up…" sentence with "You're all set. Install the FlockPulse mobile app and sign in with the email address your invitation was sent to." plus the two store links. Keep {showContinueToLogin(role) && loginButton} exactly as is.
   - Render links as plain anchors: target="_blank", rel="noopener noreferrer", with visible text and the same pill styling family as the login button (secondary style). Both light and dark classes are needed.
   - Replace the stale DIP-FP-201-web comment with a short FP-306 comment.
3. Write scripts/test-fp306-store-links.ts, in the style of the FP-254 script: check that STORE_LINKS has exactly one ios and one android entry, URLs are https, hosts are apps.apple.com and play.google.com, the iOS URL ends in the numeric id, the Android URL carries id=com.jwpunzalan.flockpulsemobile, labels are non-empty, and showContinueToLogin behavior is unchanged for ADMIN, LEADER, MEMBER, null.
4. Run tsc and lint; run the new script and the FP-254 script.

### Files to Create/Modify
- Modify: src/features/registration/registration-complete.ts
- Modify: app/register/complete/CompleteProfileForm.tsx
- Create: scripts/test-fp306-store-links.ts (force-add)
- Create: documentation/dips/DIP-FP-306.md (the bootstrap save of this DIP)
Nothing else may change. Show git diff dev <branch> -- for every file the DIP says must stay untouched: src/features/invitations/invitation.service.ts and everything under supabase/ (zero output).

### Migration Files (if applicable)
None.

### Branch Name
feature/FP-306-store-links-registration-complete

### Commit Message
FP-306: show App Store and Google Play links on registration-complete

### Pull Request Description
Plain GitHub markdown. Map behavior to each criterion:
- Both roles' success screens show working store links instead of "your admin will follow up".
- Login button behavior is unchanged per role.
- No secrets, no test accounts in text.
State exactly what was NOT tested: the screen in a browser with a real registration; the links on a phone; dark mode rendering; the hosted database (not touched).
Manual steps for Joseph (after both stores are live):
1. On a phone, open the App Store link and the Google Play link; both must show FlockPulse with an install button.
2. Merge into dev, wait for Vercel Ready.
3. Register a throwaway Member and a throwaway Admin invitation; on the success screen tap both store links on a phone.
4. Then edit the OWGC invitation email in Community Settings (remove test-app wording).
List any deviations from this DIP with reasons.

### Jira Linkage
- PDEEpicID: FP-170
- PDEStoryID: FP-306

### Stop Point
Save this DIP verbatim to documentation/dips/DIP-FP-306.md first; do not append anything to that file afterwards. Executor notes belong only in the PR description. Branch off CURRENT dev (git fetch first), open the PR with gh pr create --base dev, quote the base in your report, and do NOT stack on any other branch. No migration exists, so nothing is applied anywhere. Do not merge: Joseph tests and merges manually. Full diffs for every file in the completion report, not a summary. Do not run git commands or deploys outside your own working folder.
