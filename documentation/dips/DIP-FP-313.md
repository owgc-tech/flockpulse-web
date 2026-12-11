### DIP — FP-313 (Web): dev:local blanks the Mailtrap and Geocodio settings

### Not covered — deliberately excluded
- No change to the app code that sends email (`src/lib/email/mailer.ts`) or checks addresses (`src/lib/geocodio.ts`). Both already behave safely when their settings are blank (see Grounding Check 4 and 5); this DIP only adds checks that prove it.
- `npm run dev` (plain `next dev`) is not changed. CLAUDE.md already says never to use it; it still reads `.env.local` as before.
- Vercel environment settings and secret rotation (FP-259) are not touched.
- Password-reset emails: on the local stack these go through Supabase Auth's own local mail catcher (`[inbucket]` in `supabase/config.toml`), not Mailtrap, so nothing changes there.
- The stale test scripts listed in MANIFEST-2026-11-20 are not touched.
- No mobile change. No migration.

### Story Summary
`npm run dev:local` (FP-263, `scripts/dev-local.mjs`) runs the web app against the local Supabase only. It overrides the three Supabase settings and `NEXT_PUBLIC_SITE_URL` in the child process, but every other setting still comes from `.env.local`, so a local run can send real invitation email through Mailtrap and spend paid Geocodio lookups, and test mail lands in the real Mailtrap log. This change makes `dev:local` set the five Mailtrap settings and `GEOCODIO_API_KEY` to empty strings in the child process environment. Next.js never replaces a setting that is already present in the process environment, so `.env.local` can no longer supply them. The app's existing fallbacks then take over: invitations are created with a "the email did not send" warning, and address checks are skipped (fail open). The decision in the ticket said "after launch (January 2027)"; Joseph picked FP-313 for today's loop on 2026-12-11, which supersedes that timing.

### Repo Target
Web (Next.js), `owgc-tech/flockpulse-web`. `dev:local`, the mailer and the Geocodio helper live only here. No dependency on the mobile repo.

### Grounding Check
Verified this session by reading `dev` at 1fff3d8 (merge of PR #284, 2026-12-11) and Jira FP-313 (Task under epic FP-170, labels `after-launch`, `tech-debt`, no comments). Re-verify each item before changing anything; if any is wrong, say so in the PR description.
1. `scripts/dev-local.mjs`: reads `API_URL`, `ANON_KEY`, `SERVICE_ROLE_KEY` from `supabase status -o env`, refuses a non-local host, prints only the host, then spawns `next dev` with `env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, NEXT_PUBLIC_SITE_URL: 'http://localhost:3000' }`. It holds the literal `const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];`, which `scripts/test-fp263-local-guard.ts` checks; keep that line exactly as it is. `package.json` line 7: `"dev:local": "node scripts/dev-local.mjs"`.
2. The only Mailtrap and Geocodio settings read anywhere in `app/` and `src/` are `MAILTRAP_HOST`, `MAILTRAP_PORT`, `MAILTRAP_USER`, `MAILTRAP_PASS`, `MAILTRAP_FROM_EMAIL` (`src/lib/email/mailer.ts` lines 21–42) and `GEOCODIO_API_KEY` (`src/lib/geocodio.ts` line 44). `documentation/legal/DATA-INVENTORY.md` line 155 lists the same six names.
3. Next.js 16.4.6 / `@next/env` 16.4.6 (from `package-lock.json`). In `@next/env`'s `processEnv`, a value from a `.env*` file is copied only when `typeof <original process.env>[key] === "undefined"`. An empty string is not `undefined`, so a setting present as `''` in the child process environment is NOT replaced by `.env.local`. Read in the published 16.4.6 package this session; not yet run against a real `.env.local` (the new test does that with a fake one).
4. `sendEmail()` (`mailer.ts` lines 34–39) throws `EMAIL_NOT_CONFIGURED` before creating any SMTP connection when `MAILTRAP_HOST`, `MAILTRAP_USER` or `MAILTRAP_PASS` is falsy. `inviteMember()` (`src/features/invitations/invitation.service.ts` lines 154–166) catches it after the invitation row and Auth login already exist and rethrows `EMAIL_SEND_FAILED` with `invitationId`. Both callers treat that as a partial success: `app/admin/invite/actions.ts` lines 67–70 return `success: true` with a warning; `app/api/invitations/route.ts` returns 201 with `{ data: { id }, warning }` (JSON envelope kept).
5. `isResolvableAddress()` (`geocodio.ts` lines 44–48) returns `true` and logs `[geocodio] GEOCODIO_API_KEY not set — skipping address verification` when the key is falsy, before any `fetch`. Callers: `app/api/events/route.ts` and `app/api/events/[id]/route.ts`.
6. `scripts/test-fp263-local-guard.ts` is pure (no database or network), calls `assertLocalDb(undefined, { allowUnset: true })` first, and ends with `process.exit(failures === 0 ? 0 : 1)`. `scripts/` is excluded in `tsconfig.json` and gitignored (`.gitignore` line 47), but `scripts/dev-local.mjs`, `scripts/lib/assert-local-db.ts` and the test are tracked, so new files under `scripts/` must be force-added (`git add -f`).
7. CI (`.github/workflows/ci.yml`) runs `npm ci`, `npm run lint`, `npm run typecheck`, `npm run build` on PRs to `dev`. It does not run the `scripts/` tests.
8. Not verified: that Windows keeps an environment variable whose value is an empty string when Node passes it to a child process (Joseph runs `dev:local` on Windows/PowerShell). The new test check 3 below runs on whatever computer runs the test, so Joseph running the test on his PC settles it.
9. Invariants: no attendance, RSVP, formation, removal or tenant rule is touched. No table, function, endpoint or error code is added. No open PR touches these files (open PRs are only Dependabot #277, #278, #281). No earlier `DIP-FP-313.md` exists.
10. Repo rules (CLAUDE.md, FP-263): never read or source `.env.local`, never `npm run dev`; every test script calls `assertLocalDb()` before connecting. Never print a key or any value of these six settings, only their names.

### Implementation Plan
1. Branch `feature/FP-313-dev-local-blank-mail-geocode` off current `dev`. Save this DIP verbatim to `documentation/dips/DIP-FP-313.md` first.
2. Create `scripts/lib/dev-local-env.mjs` (pure, no imports):
   - `export const BLANKED_VARS = Object.freeze(['MAILTRAP_HOST', 'MAILTRAP_PORT', 'MAILTRAP_USER', 'MAILTRAP_PASS', 'MAILTRAP_FROM_EMAIL', 'GEOCODIO_API_KEY']);` with a comment: keep in step with `src/lib/email/mailer.ts` and `src/lib/geocodio.ts` (the guard test checks it).
   - `export function buildDevLocalEnv(baseEnv, { apiUrl, anonKey, serviceKey })` returns a NEW object: `{ ...baseEnv, NEXT_PUBLIC_SUPABASE_URL: apiUrl, NEXT_PUBLIC_SUPABASE_ANON_KEY: anonKey, SUPABASE_SERVICE_ROLE_KEY: serviceKey, NEXT_PUBLIC_SITE_URL: 'http://localhost:3000' }` with every name in `BLANKED_VARS` set to `''` last, so nothing can put a value back. It never mutates `baseEnv`.
3. Change `scripts/dev-local.mjs`:
   - import `buildDevLocalEnv` from `./lib/dev-local-env.mjs` and pass `env: buildDevLocalEnv(process.env, { apiUrl, anonKey, serviceKey })` to `spawn`. Everything else (the `supabase status` read, the local-host refusal, the `LOCAL_HOSTS` line, signal handling) stays as it is.
   - after the existing "using the local Supabase" line, print one more line with names only, for example: `dev:local: email sending (Mailtrap) and address checks (Geocodio) are off; their settings are blank`.
   - update the header comment to say FP-313 blanks the Mailtrap and Geocodio settings the same way.
4. Extend `scripts/test-fp263-local-guard.ts` with a section `=== dev:local blanks Mailtrap and Geocodio (FP-313)`. Use only fake values (for example `fake-not-real`); never print a value, only PASS/FAIL and names.
   1. `buildDevLocalEnv` with a fake base that has a fake value for all six names plus an unrelated name: each of the six is present and `=== ''`; the four Supabase/site names equal what was passed; the unrelated name is kept; the base object is unchanged afterwards.
   2. `BLANKED_VARS` covers every `process.env.MAILTRAP_*` and `process.env.GEOCODIO_*` name used in tracked files under `src/` and `app/` (find them with `git ls-files` and a regex over the file text), so a new setting cannot slip past.
   3. The Next.js rule on this computer: make a temp folder (`mkdtempSync`), write a FAKE `.env.local` there containing all six names with fake values, then spawn `node` (shell: true, same pattern as the existing children) with the env from `buildDevLocalEnv(fake base, fake local Supabase values)`. The child loads `@next/env` resolved from the repo root and calls `loadEnvConfig(tempFolder, true)`, then prints only a JSON list of the names whose value is not `''`. Pass when that list is empty. Also run the same child with the six names absent from its env and check that the list is all six, which proves the fake file was really loaded. The real `.env.local` is never read.
   4. Graceful paths, in this test process after setting the six names to `''` in `process.env`: `sendEmail(...)` from `../src/lib/email/mailer` rejects with `code === 'EMAIL_NOT_CONFIGURED'`; `isResolvableAddress('1 Main St, Toronto ON')` from `../src/lib/geocodio` resolves `true` with `globalThis.fetch` replaced by a stub that records any call, and the stub was never called. Restore `fetch` afterwards.
   Keep `assertLocalDb(undefined, { allowUnset: true })` as the first statement.
5. Run: `npx tsx scripts/test-fp263-local-guard.ts` (all checks pass, old and new), `npm run typecheck`, `npm run lint` (or eslint on the changed files), `npm run build` if time allows.
6. App-loads check: if the Supabase CLI and Docker are available, run `npm run dev:local`, open `http://localhost:3000/login` and confirm it loads. If they are not, confirm no `.env*` file other than `.env.example` exists in your clone, start Next with the env from `buildDevLocalEnv(process.env, { apiUrl: 'http://127.0.0.1:54321', anonKey: 'fake', serviceKey: 'fake' })`, request `/login`, and report the HTTP status. Say plainly which of the two you did.
7. Commit with the message below, force-adding the files under `scripts/`. Push, and open the PR with `gh pr create --base dev` (or the REST equivalent).

### Files to Create/Modify
- Create `documentation/dips/DIP-FP-313.md` (this DIP, verbatim, frozen after the first save).
- Create `scripts/lib/dev-local-env.mjs` (force-add).
- Modify `scripts/dev-local.mjs`.
- Modify `scripts/test-fp263-local-guard.ts`.
- Must stay untouched (show `git diff dev [branch] -- <file>` with zero output): `src/lib/email/mailer.ts`, `src/lib/geocodio.ts`, `scripts/lib/assert-local-db.ts`, `package.json`, `.env.example`.

### Migration Files (if applicable)
None.

### Branch Name
feature/FP-313-dev-local-blank-mail-geocode

### Commit Message
FP-313: Blank the Mailtrap and Geocodio settings in dev:local

### Pull Request Description
Plain GitHub markdown. Include:
- Before / After: before, `npm run dev:local` still picked up the Mailtrap and Geocodio settings from `.env.local`, so a local run could send real email and use paid address lookups; after, those six settings are blank in the local app, email sending fails with the existing "email did not send" warning and address checks are skipped.
- Each acceptance criterion with how it is met:
  - Blank in the child process: `buildDevLocalEnv` and test checks 1 and 3.
  - App starts and loads; email and address paths fail gracefully: step 6 result, test check 4, and the manual steps below.
  - `test-fp263-local-guard.ts` still passes with checks for the new behavior: the full run output.
  - No key or value printed; `.env.local` never read or modified: the script and test print names only; the test writes only a fake `.env.local` in a temp folder.
- Deviations from this DIP, with reasons.
- Not tested: a real `npm run dev:local` against a running local Supabase (unless step 6 did it), Windows (the test was run on Linux unless stated), and a real send attempt.
- Manual steps for Joseph on his PC:
  1. `npx tsx scripts/test-fp263-local-guard.ts`: expect "All checks passed" (this also proves the blank-setting rule holds on Windows).
  2. `supabase start`, then `npm run dev:local`: expect the new "email sending (Mailtrap) and address checks (Geocodio) are off" line, and `http://localhost:3000` loads.
  3. As a local Admin, send an invitation: expect the invitation to be created with the warning that the email did not send, and nothing new in the Mailtrap sent log.
  4. Create or edit an event with a street address: expect it to save, and the terminal to show `[geocodio] GEOCODIO_API_KEY not set — skipping address verification`.

### Jira Linkage
- PDEEpicID: FP-170
- PDEStoryID: FP-313

### Stop Point
Save this DIP verbatim to documentation/dips/DIP-FP-313.md and do not append executor notes, observations, or any other content to that file after the initial save. Executor observations belong exclusively in the PR description. Branch off current dev and open the PR with gh pr create --base dev; quote the base in your report and do NOT stack it on any other branch. Do not apply any migration to a remote database and do not merge: Joseph applies migrations after review, tests, and merges manually.

Include full diffs for every file in your completion report per Section 5, rule 13, not a summary.
