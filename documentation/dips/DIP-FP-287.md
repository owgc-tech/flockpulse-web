# DIP — FP-287 (Web): replace the legal page texts with Harvey's final versions

### Not covered — deliberately excluded
- No database change, no migration, no SQL. The Terms and Privacy effective dates in `legal_document_versions` are NOT touched (changing them sends every member to the one-time accept screen; that happens 30 days after the notice email, later). The agreement dates (`subscription_effective_date`, `dpa_effective_date`) are set at release by Joseph with one SQL statement, not here.
- The real effective date. Harvey's files say "the day this version is published on flockpulse.ca". That sentence stays as it is in this DIP. A small docs-only change at release puts the real date in all seven files.
- `website-notices.md` is NOT served by the site. Its texts (tick-box sentence, trial notice, pricing text) are already in the code from FP-282 (PR #266). It is saved under `documentation/legal/` only as the written source. `still-open.md` (Harvey's internal notes) is not added anywhere.
- Mobile repo: not touched.
- Release to production (main): not part of this DIP. Joseph releases later (Vercel region and Supabase checks first; see Jira FP-286).
- No change to the site gate (`src/lib/site-gate.ts`, `GATE_PUBLIC_PATHS` stays exactly the four paths), `proxy.ts`, `LegalPage.tsx` rendering, or any route file.

### Story Summary
FP-282 (PR #266) added placeholder pages for the Subscription Agreement, the Data Processing Agreement and the Sub-processors list, and the founder tick box. Harvey has now delivered the final v1.0 texts for all seven legal pages (Terms, Privacy Policy, Support, Account Deletion and the three new ones). Joseph decided on 2026-11-30 (FP-171) to publish them without waiting for the lawyer. This DIP copies the seven final files into `content/legal/`, makes the unfinished-text check also catch `[CONFIRM`, updates the tests, and saves `website-notices.md` as documentation. No behaviour changes besides the page texts.

### Repo Target
Web (Next.js), `owgc-tech/flockpulse-web`. Depends on FP-282 (PR #266) being merged into `dev`: it is (merge commit 0b794f2). No dependency on the mobile repo.

### Grounding Check
READ in this session (re-verify first; if any of this is wrong, STOP and report):
- `content/legal/` holds exactly seven files: `account-deletion-page.md`, `data-processing-agreement.md`, `privacy-policy.md`, `sub-processors.md`, `subscription-agreement.md`, `support-page.md`, `terms-of-service.md`. The three agreement files are small placeholders (96 to 107 bytes) containing `**Effective date:** [TO DECIDE]`.
- `src/features/legal-pages/legal-content.ts`: `stripChangeLog(markdown)` cuts at a line `## Change log` and removes a trailing `---`; `hasUnfinishedMarkers(markdown)` returns true when the text includes `[TO DECIDE` or `[CHECK`; `LEGAL_LINKS` maps all seven `.md` names to their routes (`privacy-policy.md` to `/privacy`, `terms-of-service.md` to `/terms`, `support-page.md` to `/support`, `account-deletion-page.md` to `/delete-account`, `subscription-agreement.md` to `/subscription-agreement`, `data-processing-agreement.md` to `/data-processing-agreement`, `sub-processors.md` to `/sub-processors`); `resolveLegalHref` returns other values unchanged.
- `src/features/legal-pages/LegalPage.tsx` renders with `react-markdown` + `remark-gfm` (tables work) and calls `notFound()` when `VERCEL_ENV === 'production'` and the text (after `stripChangeLog`) has an unfinished marker.
- `scripts/test-fp249-legal-pages.ts`: has `FILES` (four final files) with a per-file `ENDS_WITH` regex (what the stripped text must end with), a `PLACEHOLDERS` block (three files, asserts they hold `[TO DECIDE]` and "This document is being finalized."), and "seven documents in total (4 final + 3 placeholders)".
- `scripts/test-fp282-public-site.ts` (about line 263): asserts each of the three placeholder files holds `[TO DECIDE]`.
- Harvey's files were checked by Atlas with the repo's own `stripChangeLog` and `hasUnfinishedMarkers`: none of the eight files has an unfinished marker above its change log, and none has `[CONFIRM`.
- Markers inside change logs are expected (the Privacy Policy change log quotes `[TO DECIDE]`); `stripChangeLog` removes them before the check.
- Invariants: no tenant data, no access-control change, no new table, no endpoint, no error code. Nothing here touches the attendance, formation or removal rules.

### Implementation Plan
0. **Bootstrap:** save this DIP verbatim to `documentation/dips/DIP-FP-287.md` as the first action. Branch off CURRENT `dev`.
1. **Source files.** Joseph puts the eight final files in a folder named `legal-incoming` at the root of the web repo folder (NOT tracked; never commit it, never `git add` it; add nothing to `.gitignore`). Before copying, compute SHA-256 of each and compare with this table. If any hash differs, STOP and report; do not copy.

| File | SHA-256 |
|---|---|
| account-deletion-page.md | f8eb660f7f777e6f96836bd4f744aa97f2ca57c6ba676ac4b063824072ba815d |
| data-processing-agreement.md | 38462d13eef3eee74dd6a6029605880bbfd701707d411dc3235e7726701708bf |
| privacy-policy.md | 9d77e4a752d8fb4aada054d180df4b414c0d52b9d69d3614ba79d230fa938726 |
| sub-processors.md | 48e3aca8ef01172b6555dbbbee8b8d9c7927a67ccc33d1e57369986a1f67028d |
| subscription-agreement.md | 3734e90dadabbab3b0242bd425ff987a6fced71f334e3c9506596aa42993619d |
| support-page.md | d5274d61903b24d117f0501fec9203fd87b219e771b333b76bf49185cde70cd7 |
| terms-of-service.md | 40f6be132ce6aba0001bb94cda8e45add90f0eeffce4ee59df07996f806b7cac |
| website-notices.md | a1fdaa5fca63c26046eacd0935909188d23c6544fb1b4ac0a0a402c07f6e960d |

   If line endings were changed on the way (CRLF), report it: the hash is of the original LF files; convert to LF before hashing (`dos2unix` or equivalent) and say so in the PR.
2. Copy the seven files, unchanged (byte for byte), over the files in `content/legal/`. Copy `website-notices.md` to `documentation/legal/website-notices.md`. Do NOT edit any text (no dates, no wording, no formatting).
3. `legal-content.ts`: `hasUnfinishedMarkers` also returns true for `[CONFIRM`. Update the comment above it. No other change in that file.
4. Tests (pure and local, no database):
   - `test-fp249-legal-pages.ts`: make all seven documents "final": `FILES` holds seven names; remove the `PLACEHOLDERS` block and the "This document is being finalized." checks; set `ENDS_WITH` for the three new files from their real endings (read the last lines of each stripped file) and re-check the four existing ones (Harvey changed their endings: derive the new expectations from the files, do not weaken the check: it must still assert that the stripped text ends with the contact or closing text). Keep: no change log in the stripped text, no dangling `---`, stripped text is a prefix of the file, no `[TO DECIDE`, `[CHECK` or `[CONFIRM` above the change log, the seven routes, the three new routes NOT in `GATE_PUBLIC_PATHS`.
   - New checks (same file): (a) the seven files equal the SHA-256 table above (read the file, normalize nothing, hash); (b) every markdown link target in the seven files (regex `\]\(([^)]+)\)`) is one of the seven `.md` names, a `mailto:` address or an `https:` address, and `resolveLegalHref` turns each `.md` target into its route; (c) `hasUnfinishedMarkers('x [CONFIRM y')` is true; (d) `LegalPage` still gives 404 in production for text with a marker above its change log (keep the existing rule check, using a synthetic string, not a real file).
   - `test-fp282-public-site.ts`: remove the placeholder checks (`[TO DECIDE]`) at about line 263; replace with checks that the three files exist, start with `# FlockPulse`, and do NOT contain "This document is being finalized.".
   - Run: `tsc`, `test-fp249-legal-pages`, `test-fp282-public-site`, `test-site-gate` (must stay 104/104), `test-fp213-wording`, `test-fp185-web-footer`, lint, and a production-flavoured local build: all seven routes render with their real text (check one distinctive sentence per page), none returns 404, none shows "This document is being finalized."
5. Show `git diff dev [branch] --stat` and prove with zero output (`git diff dev [branch] -- [file]`) that these are untouched: `src/lib/site-gate.ts`, `proxy.ts`, `src/lib/auth/middleware.ts`, `src/features/legal-pages/LegalPage.tsx`, every file under `app/`, `src/features/public-site/plans.ts`, `supabase/`, `scripts/test-site-gate.ts`, `vercel.json`.

### Files to Create/Modify
- Modify (replace content, byte for byte): `content/legal/terms-of-service.md`, `privacy-policy.md`, `support-page.md`, `account-deletion-page.md`, `subscription-agreement.md`, `data-processing-agreement.md`, `sub-processors.md`
- Create: `documentation/legal/website-notices.md`, `documentation/dips/DIP-FP-287.md`
- Modify: `src/features/legal-pages/legal-content.ts`, `scripts/test-fp249-legal-pages.ts`, `scripts/test-fp282-public-site.ts`
- Do NOT commit: the `legal-incoming/` folder.

### Migration Files (if applicable)
None. Do not write or apply any SQL.

### Branch Name
feature/FP-287-publish-legal-texts

### Commit Message
FP-287: replace the legal page texts with Harvey's final versions (7 pages) and save the website notices

### Pull Request Description
Plain GitHub markdown. Map to the acceptance criteria of FP-287: (1) seven files byte-identical (hash table checked in the test); (2) no placeholder text, all seven render in a production-flavoured build (give the evidence); (3) `[CONFIRM` caught and the production 404 rule still works; (4) every link resolves (test result); (5) `website-notices.md` saved as documentation only, `still-open.md` not added; (6) no migration and no change to `legal_document_versions`; (7) tests listed with results. State: deviations from this DIP with reasons; exactly what was NOT tested (a real deployment, a browser, a phone, dark mode, how the long Privacy Policy tables look on a narrow screen); the base branch (`dev`). Steps for Joseph after the merge: open each of the seven URLs on `preview.flockpulse.ca` (no login) and read them; check the two long tables in the Privacy Policy on a phone; check that the links between the pages work.

### Jira Linkage
- PDEEpicID: FP-170
- PDEStoryID: FP-287

### Stop Point
Save this DIP verbatim to documentation/dips/DIP-FP-287.md and do not append executor notes, observations, or any other content to that file after the initial save. Executor observations belong exclusively in the PR description. Branch off current dev and open the PR with gh pr create --base dev; quote the base in your report and do NOT stack it on any other branch. Do not apply any migration to a remote database and do not merge: Joseph merges manually after review. Do not run git commands or deploys in a folder another tool is using; Joseph does not touch the web repo folder while you work.

Include full diffs for every file in your completion report per Section 5, rule 13, not a summary. For the seven text files, the full diff is the whole new file: instead of printing 57 KB of text, print `git diff --stat`, the SHA-256 table result and `git diff dev [branch] --word-diff-regex=. --stat`; and say that the files are byte-identical to the hashes above. Print in full every code and test file you change.
