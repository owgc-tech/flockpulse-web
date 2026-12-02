DIP — FP-174 (Web): internal security review of the API (read-only, report only)

### Not covered — deliberately excluded
- No code changes, no fixes, no migrations. Findings are reported, not fixed. Atlas files tickets from the report.
- No live or hosted-database testing (Joseph runs the two-account tests separately). No mobile repo. No external pen test.
- FP-229 database privilege items (Atlas is checking those separately).

### Story Summary
FP-174 asks for an internal pass over tenant isolation, authentication and IDOR before launch. This job reviews every API route and the shared auth wrapper by reading code, and writes one report. A "finding" means a concrete way one community, or one role, could reach data or actions it should not.

### Repo Target
Web (flockpulse-web). Docs only. No dependency on the mobile repo.

### Grounding Check
Verified by Atlas on 2026-12-02 in a read-only clone (dev tip 17c1864). Re-verify all of it first, and tell me anything that is wrong:
- app/api has 70 route.ts files. All 70 mention withAuth. 49 mention requireRole; 21 do not.
- src/lib/auth/middleware.ts exports Role, AuthContext, RouteHandler, isExactlyLeaderTier, isAdminTier, isLeaderTierOrAbove, errorResponse, requireRole, withAuth.
- scripts/security/ is tracked and holds check-db-privileges.sql, probe-direct-access.mjs, snapshot-privileges.sql. documentation/security/ exists (BRANCH-PROTECTION-SETUP.md).
Domain rules to check against (do not change any of them):
- Tenant id is always taken from the authenticated JWT on the server, never from a body, query or path value.
- Data is read with the service role (serviceClient), so row-level security is NOT the gate. The access rules live in withAuth, requireRole and the service and repository code. A missing tenant filter is therefore a real leak.
- Roles are additive: Admin includes Leader includes Member. A Leader sees only the members assigned to them (assignments table, assignment_type = 'LEADER', leader_member_id).
- RSVP roster on the mobile Event Detail follows FP-240 (decline reasons only to Admin tier, the decliner's own leader and the decliner; removed members hidden). Refusing names for task Commit/Refuse are visible only to the event owner and Admin tier (FP-221).
- The billing gate lives in withAuth. Server actions bypass it (known, FP-283); list every server action you find but do not treat it as a new finding.
- Removed members are anonymous shells (members.deleted_at IS NOT NULL). Check that no route returns identifying data for them.
- Use canonical error codes (Engineering Spec section 6); note any invented ones.

### Implementation Plan
1. First action, before anything else: save this DIP text verbatim to documentation/dips/DIP-FP-174.md. Never append to that file afterwards.
2. Branch off CURRENT dev: feature/FP-174-internal-security-review. Do not stack on any other branch.
3. Read src/lib/auth/middleware.ts fully. Report exactly how tenant, role and member id reach a handler, and anything that could let a caller influence them.
4. Build an inventory of all 70 routes: path, HTTP methods, wrapper and minimum role, where tenant id comes from, which ids arrive from path, query or body, which service or repository function runs, which tables it touches.
5. Review each route for: (a) tenant id never from client input; (b) every id from path, query or body is verified to belong to the caller's tenant before use (IDOR), including ids nested in JSON; (c) the role check matches the domain rules above, including Leader scope; (d) mass assignment (a request body spread straight into an update); (e) list endpoints filter by tenant and have sane limits; (f) responses never include other tenants' data, removed members' identifying data, or fields the caller's role must not see; (g) errors do not leak existence of other tenants' rows (NOT_FOUND vs FORBIDDEN_SCOPE consistency); (h) logging and audit entries contain ids, not names or other personal data.
6. Review the 21 routes without requireRole first and most closely. For each, say what protects it instead.
7. Search for use of serviceClient and for "use server" outside app/api, and list every place that reads or writes data without going through withAuth.
8. Search for any place that trusts a client-sent tenant_id, role, member_id or is_admin value.
9. Rate each finding Critical, High, Medium or Low. For each give: file and line, the exact request that would exploit it (method, path, who sends it, what changes), what you READ to confirm it, and a suggested fix in one or two sentences. Mark each finding "confirmed by reading" or "suspected". Do not claim a route is safe unless you read its code and its service and repository functions.
10. Write the report to documentation/security/FP-174-internal-review-2026-12.md: a one-paragraph summary, the findings sorted by severity, the route inventory table as an appendix, and a "checked and found fine" list. No secrets, keys or real personal data anywhere in the file.
11. Do not fix anything, do not edit any other file, do not create Jira tickets.

### Files to Create/Modify
Create: documentation/dips/DIP-FP-174.md (the verbatim save) and documentation/security/FP-174-internal-review-2026-12.md. Modify: nothing else. Show git diff dev <branch> -- for any other path with zero output.

### Migration Files (if applicable)
None.

### Branch Name
feature/FP-174-internal-security-review

### Commit Message
FP-174: add internal API security review report

### Pull Request Description
Plain GitHub markdown. Summarize the top findings by severity with file and line. Say exactly what was read and what was NOT tested (no running server, no hosted database, no browser, no concurrency). List any claim in this DIP that turned out wrong.

### Jira Linkage
- PDEEpicID: FP-170
- PDEStoryID: FP-174

### Stop Point
Save this DIP verbatim to documentation/dips/DIP-FP-174.md and do not append executor notes, observations, or any other content to that file after the initial save. Executor observations belong exclusively in the PR description. Branch off current dev and open the PR with gh pr create --base dev; quote the base in your report and do NOT stack it on any other branch. Do not apply any migration to a remote database and do not merge: Joseph merges manually after review. Include the full contents of the report file and the full diffs for every file in your completion report, not a summary.
