# DIP — FP-302 (Web): Put the real effective date (2026-12-06) in the seven legal documents

## Not covered — deliberately excluded
- Any code, migration or database change. The two agreement dates in `legal_document_versions` (`subscription_effective_date`, `dpa_effective_date`) are set separately by Joseph in the SQL Editor at release. Do not touch the database.
- Terms of Service and Privacy Policy acceptance dates in the database (`terms_effective_date`, `privacy_effective_date`). Those are bumped later, after the 30-day notice to existing communities (about Jan 1), with a second small docs change then.
- The "Last updated" lines (they stay 2026-11-30), the change logs, and every other word in the seven files.
- documentation/legal/website-notices.md also quotes the old sentence; leave it alone.
- The mobile repo.

## Story Summary
Harvey's legal documents say "**Effective date:** the day this version is published on flockpulse.ca" (FP-287). The real date is put in at release as a small docs-only change. Release is planned for Sunday 2026-12-06. This job replaces that one line in each of the seven files with `**Effective date:** 2026-12-06` (ISO format, same style as the Last updated line) and updates the test that pins the files by hash.

## Repo Target
Web (Next.js): owgc-tech/flockpulse-web. Docs and one test script only.

## Grounding Check
VERIFIED by Atlas on web dev e5da014 (re-verify first; if anything is wrong, say so in the PR).
- content/legal/ holds exactly seven files: account-deletion-page.md, data-processing-agreement.md, privacy-policy.md, sub-processors.md, subscription-agreement.md, support-page.md, terms-of-service.md. Each contains the line `**Effective date:** the day this version is published on flockpulse.ca` once (line 3 in privacy-policy and terms-of-service, line 4 in the other five). Each also has `**Last updated:** 2026-11-30`. The three new documents also have `**Version:** 1.0`.
- scripts/test-fp249-legal-pages.ts: line ~149 `const EFFECTIVE = '**Effective date:** the day this version is published on flockpulse.ca';` is used for all seven files in `DATE_LINES`; the check is that the date lines of each file equal that exact list. Line ~206-220: a `SHA256` table with one hash per file, compared with the SHA-256 of the file bytes read as is (no normalizing).
- The current SHA-256 of the seven files equals the table today (Atlas ran sha256sum: f8eb660f…, 38462d13…, 9d77e4a7…, 48e3aca8…, 3734e90d…, d5274d61…, 40f6be13…, in the table's order). The files are LF only (no carriage return; a test checks it). Keep LF.
- Only scripts/test-fp249-legal-pages.ts references the sentence in code or tests; the files themselves and documentation/legal/website-notices.md and DIP-FP-287.md also quote it (documentation only).
- Invariants: no attendance, formation, RBAC or tenant data is touched.

## Implementation Plan
Bootstrap first: save this DIP verbatim to documentation/dips/DIP-FP-302.md before any change; never append to it. Then `git fetch`, branch feature/FP-302-legal-effective-date off CURRENT origin/dev (quote the commit). Do NOT stack on any other branch.
1. In each of the seven files, replace ONLY the line `**Effective date:** the day this version is published on flockpulse.ca` with `**Effective date:** 2026-12-06`. Keep LF line endings and the final newline exactly as they are. Use a small script or exact string replace; do not reformat anything.
2. In scripts/test-fp249-legal-pages.ts: change the `EFFECTIVE` constant to `'**Effective date:** 2026-12-06'` and replace the seven values in the `SHA256` table with the new SHA-256 of each changed file (compute with `sha256sum` or Node `createHash`). Change nothing else in that script; its comment mentioning "the effective-date line is a sentence for now" may be updated to say the real date is now in.
3. Run: `npx tsc --noEmit`; `npx tsx scripts/test-fp249-legal-pages.ts` (all checks pass, including the built-page checks if a `.next` build exists; run `npx next build` first so the rendered checks are not skipped); `npx tsx scripts/test-fp282-public-site.ts` (the agreement pages are checked there too).
4. Show the proof of the one-line change: for every file, `git diff --stat dev [branch] -- content/legal/<file>` must show 1 insertion and 1 deletion, and paste the old and new SHA-256 of each file in the PR.

## Files to Create/Modify
Create: documentation/dips/DIP-FP-302.md (verbatim, frozen). Modify: the seven files under content/legal/; scripts/test-fp249-legal-pages.ts (scripts/ is gitignored in places: the file is already tracked, so a normal `git add` works; use `-f` only if git refuses).
Must stay untouched (show empty `git diff dev [branch] --` for each): everything under src/ and app/, supabase/, package.json, package-lock.json, documentation/legal/, scripts/test-fp282-public-site.ts.

## Migration Files
None. Do not apply anything to a database.

## Branch Name
feature/FP-302-legal-effective-date

## Commit Message
FP-302: put the real effective date (2026-12-06) in the seven legal documents

## Pull Request Description
Plain GitHub markdown. State: docs-only; one changed line per file (paste the seven `--stat` lines); old and new SHA-256 per file; the test and build results with the number of checks and none skipped; what was NOT tested (a browser view of the pages). Manual steps for Joseph after the merge and Vercel Ready: open /privacy, /terms, /support, /delete-account, /subscription-agreement, /data-processing-agreement and /sub-processors on preview.flockpulse.ca and confirm each shows "Effective date: 2026-12-06" and "Last updated: 2026-11-30" on separate lines.

## Jira Linkage
- PDEEpicID: FP-170
- PDEStoryID: FP-302

## Stop Point
Save this DIP verbatim to documentation/dips/DIP-FP-302.md and do not append executor notes, observations, or any other content to that file after the initial save. Executor observations belong exclusively in the PR description. Branch off current dev and open the PR with gh pr create --base dev; quote the base in your report and do NOT stack it on any other branch. There is no migration; do not apply anything to a database; do not merge: Joseph tests and merges manually.

Include full diffs for every file in your completion report per Section 5, rule 13, not a summary (for the seven legal files the one-line diff of each, for the test script the full diff).
