### DIP — FP-316 (Web): clear the two old local-DB guard-test failures (test-fp301, test-fp265)

### Not covered — deliberately excluded
- `scripts/test-fp263-local-guard.ts` is not changed. Neither check is loosened: check 1 (every tracked `scripts/test-*.ts` contains `assertLocalDb(`) keeps covering every script, and check 2 (the first `assertLocalDb(` comes before the first `createClient(`) keeps comparing text positions.
- `scripts/lib/assert-local-db.ts` is not changed (no new option, no override).
- No other test script is touched. No app code under `app/` or `src/`, no migration, no mobile change.
- Part B of `test-fp265-reset-flow.ts` (the local Supabase flow) is not re-run here; it needs Docker and a running local Supabase.

### Story Summary
Running `npx tsx scripts/test-fp263-local-guard.ts` on `dev` (after FP-313 merged, 2026-12-11) passes every check except two, both from older scripts. `test-fp301-password-input.ts` never calls `assertLocalDb(`, so check 1 fails. `test-fp265-reset-flow.ts` calls `assertLocalDb()` only inside `partB()` (line 163), below the `flow()` helper whose body holds both `createClient(` calls (lines 79 and 82), so check 2 fails on text position even though the helpers run after the guard. This change fixes the two scripts, not the guard test: test-fp301 gets the same one-line guard every other pure script already uses, and test-fp265's guard moves to the top of the script, where every other database script has it. The guard test then reports no FAIL lines.

Decisions, with reasons:
- (a) test-fp301: ADD `assertLocalDb(undefined, { allowUnset: true });`, do not exempt "scripts with no `createClient(`" from check 1. 21 tracked test scripts contain `createClient(`, but 9 more database scripts reach the local database another way: `test-fp45`, `test-fp58-59-62`, `test-fp69-72` and others use `docker exec ... psql` or call `src/` services, with no literal `createClient(`. An exemption keyed on that text would drop all of them from check 1, so a new psql-based script could ship with no guard and the test would still pass. That loophole is worse than one line in a pure script. `allowUnset` is the existing, documented mode for pure scripts (`assert-local-db.ts` lines 32–36; used by 14 scripts, including the guard test itself): an unset URL is allowed, a set non-local URL is still refused.
- (b) test-fp265: MOVE the guard to top level, do not teach check 2 to tell definitions from calls. Telling a function definition from a call by text would need a parser or fragile regexes, and a mistake there would quietly let a top-level client slip in before the guard in some future script. Moving the call is a two-line change and matches the other 28 database scripts, which all call the strict `assertLocalDb();` at top level. The strict form (no `allowUnset`) is kept because Part B always runs and needs the local URL; today the script already exits 1 when the URL is unset (Part B's guard), so the only behavior change is that it now refuses before Part A instead of after it.

### Repo Target
Web (Next.js), `owgc-tech/flockpulse-web`. Test scripts only.

### Grounding Check
Verified this session by reading `dev` at 38a4064 (merge of PR #285, FP-313, 2026-12-11) and Jira FP-316 (Task, To Do, no parent epic, no labels) with its one comment (notes carried from duplicate FP-317). Re-verify each item before changing anything; if any is wrong, say so in the PR description.
1. `scripts/test-fp263-local-guard.ts` lines 66–79: check 1 lists tracked `scripts/test-*.ts` with `git ls-files scripts` and fails any file whose text lacks `assertLocalDb(`; check 2 fails any file where `indexOf('assertLocalDb(') > indexOf('createClient(')` and `createClient(` is present. Import lines (`import { assertLocalDb } from`, `import { createClient } from`) have no `(` and do not count.
2. `scripts/test-fp301-password-input.ts` (75 lines): imports only `node:fs`, `node:path`, `react`, `react-dom/server` and `../src/components/PasswordInput` (which imports only `react`). It renders markup and scans `app/` and `src/` files. No database, no network, no `createClient(`, no `assertLocalDb`. First statement after imports: `let failed = 0;` (line 11).
3. `scripts/test-fp265-reset-flow.ts` (170 lines): imports `assertLocalDb` (line 14); Part A (lines 29–64) is pure; `flow()` (lines 76–160) creates clients at line 79 (`createClient(url, SERVICE_ROLE_KEY)`) and line 82 (`anonClient` arrow); `partB()` (lines 162–166) calls `assertLocalDb();` then `flow(...)` twice. The header comment line 4 says Part B is "local Supabase only (assertLocalDb)".
4. `scripts/lib/assert-local-db.ts`: `assertLocalDb(url = process.env.NEXT_PUBLIC_SUPABASE_URL, { allowUnset })` returns when the URL is unset and `allowUnset` is true, returns when the host is `127.0.0.1`, `localhost` or `[::1]`, and otherwise prints only the host and calls `process.exit(1)`.
5. Conventions: 14 tracked test scripts call `assertLocalDb(undefined, { allowUnset: true });` at top level (pure scripts, for example `test-fp185-web-footer.ts`, `test-fp306-store-links.ts`); every other test script calls `assertLocalDb();` at top level. test-fp265 is the only one that calls it inside a function.
6. `scripts/` is gitignored (`.gitignore` line 47); the test scripts are tracked, so changed files must be force-added (`git add -f`). `scripts/` is excluded from `tsconfig.json`, so `npm run typecheck` does not check them; CI (lint, typecheck, build) does not run the `scripts/` tests.
7. No open PR touches these files (open PRs are only Dependabot #277, #278, #281). No earlier `DIP-FP-316.md` exists.
8. Repo rules (CLAUDE.md, FP-263): never read or source `.env.local`, never `npm run dev`, every test script calls `assertLocalDb()` before connecting, never apply migrations or SQL to a hosted project.

### Implementation Plan
1. Branch `feature/FP-316-guard-test-fixes` off current `dev`. Save this DIP verbatim to `documentation/dips/DIP-FP-316.md` first.
2. `scripts/test-fp301-password-input.ts`:
   - add `import { assertLocalDb } from './lib/assert-local-db';` after the existing imports;
   - add `assertLocalDb(undefined, { allowUnset: true });` as the first statement after the imports, before `let failed = 0;`;
   - in the header comment, add "Pure: calls assertLocalDb with allowUnset (FP-263, FP-316)." Nothing else changes.
3. `scripts/test-fp265-reset-flow.ts`:
   - add `assertLocalDb();` as the first statement after the imports (before `let failed = 0;`, line 22), with a one-line comment: `// FP-263/FP-316: refuse anything but the local Supabase before any test runs.`
   - remove the `assertLocalDb();` line from `partB()`, so the guard runs exactly once;
   - header comment line 4: change "(assertLocalDb)" to say the whole script runs only with a local Supabase URL (the guard runs first). Nothing else changes.
4. Run, with `NEXT_PUBLIC_SUPABASE_URL` unset in the shell and no `.env*` file read:
   - `npx tsx scripts/test-fp263-local-guard.ts`: expect no FAIL lines and "All checks passed".
   - `npx tsx scripts/test-fp301-password-input.ts`: expect "ALL PASSED". If a check unrelated to the guard fails (for example the PasswordInput usage count), report it and do not fix it here.
   - `npx tsx scripts/test-fp265-reset-flow.ts` with the URL unset: expect exit 1 with the refusal message and no PASS lines (the guard now runs before Part A).
   - `NEXT_PUBLIC_SUPABASE_URL=https://abcd.supabase.co npx tsx scripts/test-fp265-reset-flow.ts` (fake host, no key set): expect exit 1 with "got host abcd.supabase.co" and no other output. Nothing is contacted, because the script exits before any client is created.
   - `npx tsx scripts/test-fp301-password-input.ts` with the same fake hosted URL: expect exit 1 (allowUnset still refuses a set non-local URL).
   - `npx eslint scripts/test-fp301-password-input.ts scripts/test-fp265-reset-flow.ts` and `npm run typecheck`.
5. Commit with the message below, force-adding both files under `scripts/`. Push, and open the PR with `gh pr create --base dev` (or the REST equivalent).

### Files to Create/Modify
- Create `documentation/dips/DIP-FP-316.md` (this DIP, verbatim, frozen after the first save).
- Modify `scripts/test-fp301-password-input.ts` (force-add).
- Modify `scripts/test-fp265-reset-flow.ts` (force-add).
- Must stay untouched (show `git diff dev [branch] -- <file>` with zero output): `scripts/test-fp263-local-guard.ts`, `scripts/lib/assert-local-db.ts`, `package.json`.

### Migration Files (if applicable)
None.

### Branch Name
feature/FP-316-guard-test-fixes

### Commit Message
FP-316: Guard test-fp301 and move test-fp265's guard to the top

### Pull Request Description
Plain GitHub markdown. Include:
- Before / After: before, the local-DB guard test failed on two older scripts (test-fp301 had no guard; test-fp265's guard sat below its client-creating helpers); after, both scripts call the guard first and the guard test reports no failures, with the guard test itself unchanged.
- Why the scripts were fixed instead of the guard test (the two decisions above, one sentence each).
- The run output of step 4, and the zero-output `git diff` for the untouched files.
- Deviations from this DIP, with reasons.
- Not tested: test-fp265 Part B against a running local Supabase, and Windows (the tests were run on Linux).
- Manual steps for Joseph on his PC:
  1. `npx tsx scripts/test-fp263-local-guard.ts`: expect "All checks passed" with no FAIL lines.
  2. Optional, with `supabase start` running and the local values from `supabase status -o env`: `npx tsx scripts/test-fp265-reset-flow.ts`, expect "ALL PASSED".

### Jira Linkage
- PDEEpicID: none on the ticket
- PDEStoryID: FP-316

### Stop Point
Save this DIP verbatim to documentation/dips/DIP-FP-316.md and do not append executor notes, observations, or any other content to that file after the initial save. Executor observations belong exclusively in the PR description. Branch off current dev and open the PR with gh pr create --base dev; quote the base in your report and do NOT stack it on any other branch. Do not apply any migration to a remote database and do not merge: Joseph applies migrations after review, tests, and merges manually.

Include full diffs for every file in your completion report per Section 5, rule 13, not a summary.
