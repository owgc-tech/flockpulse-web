# DIP — FP-172, FP-173 (Web): billing foundation — data model, access gate, operator override

*Drafted 2026-11-30 by Atlas for Joseph. Part 1 of 3. Replaces nothing. Web repo only.*

### Not covered — deliberately excluded
- **Stripe itself** (Checkout, webhook, Customer Portal, Stripe Price IDs, `plan_price` mapping). That is DIP 2. This DIP only creates the columns the webhook will later fill.
- **Seat limit** (member cap, invite counting). That is DIP 3. Reason from the grounding below: the cap must live on `invitations` only; do not add a trigger on `members` (see Grounding G5).
- **Owner billing screen, public pricing page, founder self-serve flow, banners.** DIP 3.
- **Mobile app changes** (friendly screen for the new error codes). A separate mobile DIP, sent only after Apple and Google have approved the first build. Nothing in this DIP changes behavior for existing communities, because all existing communities are backfilled as free (override FULL).
- **Web admin pages that read data on the server without going through `withAuth`.** The gate below covers the API layer. Whether server-rendered admin pages need their own check is reported by Claude Code (Implementation step 9), not fixed here.
- **90-day data deletion after cancellation, refund policy, tax.** Later.
- No change to `create_tenant_and_founding_admin()` or `complete_registration()`.

### Story Summary
FP-172 adds organization-level billing: the community pays, members never see a paywall. FP-173 sets the prices: Starter up to 75 members $25, Community up to 200 $49, Growth up to 500 $79, Network up to 1,500 $129 per month; yearly is 10 times monthly; over 1,500 is Enterprise (by hand); USD; 30-day free trial on every plan. Joseph also requires that selected tenants can get a discount or a free period, separate from the trial, and that billing is testable without paying. This DIP lays the foundation: a `plans` table, billing columns on `tenants`, one SQL function that turns those columns into an access state (FULL, GRACE, READ_ONLY, LOCKED), an operator-only override with an optional end date, an environment switch to disable enforcement outside production, and the gate in the API wrapper.

The two stories belong together because FP-173's prices are seed data for the table FP-172 creates.

### Repo Target
Web (`owgc-tech/flockpulse-web`), because the data model, the gate and the API wrapper all live there. No dependency on the mobile repo. The phone must tolerate an older server: nothing here is called by the phone yet.

### Decisions this DIP implements (Joseph, 2026-11-30, recorded on FP-172 comments and FP-173)
- Trial: 30 days, no card. After it ends, read-only until paid.
- Failed payment: 14 days of grace with full access; then read-only.
- Canceled: locked. Data kept 90 days (deletion job is a later DIP).
- Existing communities (OWGC, Riverside): free forever through the override.
- Discount or free period for a selected tenant: operator-set only; free period is an override with an end date; discounts that change money are Stripe coupons (DIP 2).
- Enforcement can be switched off on local, CI and preview, and is always on in production.

### Grounding Check
**Everything below was read in `owgc-tech/flockpulse-web` at `dev` commit `ec2d257` (merge of PR #262, 2026-11-29) in Atlas's session. Claude Code must re-verify each item first and report any mismatch before writing code.**

- **G1. Next migration number.** The newest migration is `20261121000091_drop_birthdate.sql`; `supabase/migrations` holds 92 files (000 to 091). Next free: `20261130000092_billing_foundation.sql`. Confirm no other open PR has taken 092.
- **G2. `tenants` has no billing columns.** Created in `20260629000000_create_tenants_and_members.sql` (id, name, created_at); later migrations added description, logo_url, tagline, timezone, RSVP and task settings, invite email template. Grep for `billing` or `stripe` found nothing.
- **G3. API-only access (FP-228).** `20261004000075_api_only_data_access.sql` revokes SELECT/INSERT/UPDATE/DELETE on all public tables from `authenticated`, revokes everything from `anon`, and sets default privileges so later tables are closed too. New tables in `20261121000090_legal_acceptance.sql` follow the pattern: `ENABLE ROW LEVEL SECURITY; REVOKE ALL ... FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ... TO service_role;` and functions get `REVOKE EXECUTE ... FROM PUBLIC, anon, authenticated; GRANT EXECUTE ... TO service_role;`. Copy that pattern exactly. Note: the older policy `tenant_isolation_policy ON tenants FOR ALL` still exists but is inert because `authenticated` has no table privileges. Billing columns must not become reachable by `authenticated`; verify with a privilege test.
- **G4. The API wrapper.** `src/lib/auth/middleware.ts`: `withAuth(req, handler, params)` validates the bearer token, reads `tenant_id` from the token (`app_metadata`), looks up the active member (`members` where `deleted_at IS NULL`) with a service-role client, builds `AuthContext {userId, role, tenantId, memberId}`, then calls the handler. `errorResponse(code, message, status)` returns `{ error: { code, message } }`. `requireRole(min)` uses `ROLE_HIERARCHY`; Admin-tier is `isAdminTier(role)`. 69 route files use `withAuth`; handler exports include POST, PATCH, PUT and DELETE (about 56 mutation handlers). Not verified: whether any GET handler mutates data. Claude Code must grep and report.
- **G5. Where members come from.** In migrations, `INSERT INTO members` appears in `complete_registration()` and `create_tenant_and_founding_admin()` (both current in `20261121000090_legal_acceptance.sql`); older definitions in `...020`, `...022`, `...027`, `...065` are replaced. In `complete_registration()` the member row is inserted while the invitation is still `PENDING`, and the invitation is set to `ACCEPTED` afterwards. Consequence for DIP 3: a seat-count trigger on `members` would count the registrant twice at that moment. Claude Code: re-verify there is no other member-creating path (functions and TypeScript), and report.
- **G6. Invitations.** `invitations` has `status IN ('PENDING','ACCEPTED','REVOKED')` (uppercase) and **no `expires_at` column**, so pending invites hold a seat until accepted or revoked (relevant to DIP 3, not this one). Invites are created by `inviteMember()` in `src/features/invitations/invitation.service.ts`: it creates the Supabase Auth user first, then inserts the invitation (non-atomic).
- **G7. Audit.** `write_audit_log(p_tenant_id, p_entity_type, p_entity_id, p_action, p_actor_id, p_before, p_after)` (replaced in `20261006000083_audit_ids_only_and_removed_member_text.sql`) passes both values through `audit_redact_identifiers(p_entity_type, jsonb)`. `audit_logs.actor_id` is a plain nullable UUID with a same-tenant trigger only when not null. Claude Code must read `audit_redact_identifiers` and confirm it keeps `billing_override`, `billing_override_until` for entity type `'tenant'` (or add the minimum needed), and that an operator action with `actor_id = NULL` is accepted.
- **G8. Self-removal path.** `src/features/members/service.ts` calls `remove_member()`; the route is believed to be `app/api/members/me/route.ts` (DELETE). **Not verified.** Claude Code must find the exact route and method; it goes on the gate allowlist.
- **G9. Canonical error codes.** Engineering Spec section 6 has no billing codes. This DIP introduces `BILLING_READ_ONLY` and `BILLING_LOCKED` (both HTTP 403) and records them as an addition to section 6 in the PR description and the next manifest. Do not reuse `FORBIDDEN_ROLE`.
- **G10. Environment variables.** `src/lib/site-gate.ts` shows the repo's pattern: pure decision logic, `vercelEnv` passed in, tested by `scripts/test-site-gate.ts`. Follow that pattern for the enforcement switch.
- **Invariant check.** Nothing here touches RSVP, self-report, official attendance, formation, or removal rules. Tenant id still comes only from the token. The gate must not block a member from deleting their own account in any state (invariant 5, FP-235/237).

### Implementation Plan
1. **Bootstrap.** Save this DIP verbatim to `documentation/dips/DIP-FP-172-FP-173.md` before any other work. Do not append to it afterwards.
2. **Branch** `feature/FP-172-FP-173-billing-foundation` off current `dev`.
3. **Re-verify G1 to G10** and list any difference in your first report line.
4. **Migration** `supabase/migrations/20261130000092_billing_foundation.sql` (details below). Validate locally with `supabase db reset`. Never apply it to a remote project.
5. **Pure TypeScript helpers** in `src/features/billing/billing.state.ts`:
   - `type BillingState = 'FULL' | 'GRACE' | 'READ_ONLY' | 'LOCKED'`
   - `computeBillingState(row, now): BillingState`: same rules as the SQL function (below).
   - `isEnforcementDisabled({ flag, vercelEnv }): boolean`: true only when `flag === 'off'` AND `vercelEnv !== 'production'`.
   - `decideGate({ state, method, pathname, allowlist }): 'allow' | 'read-only' | 'locked'`.
6. **Repository** `src/features/billing/billing.repository.ts`: `getTenantBillingRow(tenantId)` with the service-role pattern used elsewhere. Prefer embedding the billing columns in the existing `members` lookup in `withAuth` if the `members` to `tenants` relationship is unambiguous in PostgREST; otherwise one extra select by primary key. Report the query count per request.
7. **Gate in `withAuth`.** After `ctx` is built and before the handler runs: skip if enforcement is disabled; read the tenant billing row; compute the state; call `decideGate`. On `'read-only'` return `errorResponse('BILLING_READ_ONLY', 'This community is read-only right now. Please ask your administrator.', 403)`; on `'locked'` return `errorResponse('BILLING_LOCKED', 'This community is not active right now. Please ask your administrator.', 403)`. Messages must not mention prices or plans. **Allowlist (always allowed in every state):** the self-removal route (G8), `/api/billing/status` and any path under `/api/billing/` (DIP 2 and 3 will add Owner routes; for now only status exists). READ_ONLY allows GET, HEAD and OPTIONS. LOCKED blocks everything except the allowlist. GRACE and FULL allow everything. **If the billing lookup itself errors, log with `console.error` and allow (fail open)** and say so in the PR; the reason is that an outage of our own database lookup should not lock out every community. DIP 2 revisits this.
8. **Route** `app/api/billing/status/route.ts`: `GET`, `withAuth`, returns the standard envelope `{ data: { state } }` for every role. No prices, no dates, no Stripe fields. (The phone will call it later; it must be a JSON envelope, never an empty body.)
9. **Server-rendered admin pages.** Search `app/admin` for pages and server actions that read or write through services directly (not through an API route). Do NOT change them. Report which ones exist and which would stay reachable when a community is LOCKED. This feeds DIP 3.
10. **Tests (standalone scripts, force-added because `scripts/` is gitignored):**
    - `scripts/test-billing-state.ts`: table-driven `computeBillingState` (every status; override set, expired, unset; boundary exactly at `trial_ends_at` and exactly 14 days after `past_due_since`; `PAST_DUE` with `past_due_since` NULL means GRACE), `decideGate` (every state by method by allowlisted and non-allowlisted path), `isEnforcementDisabled` (production ignores `off`; preview and undefined honor it).
    - `scripts/test-fp172-billing-sql.sql` (or `.ts` against local Supabase): the same fixtures run through `tenant_billing_state()` and compared with the TypeScript results (parity); backfill result; new-tenant defaults; override function (valid, invalid, clear, idempotent second call writes no second audit row); privileges (`anon` and `authenticated` cannot select from `plans` or call either function; `service_role` can).
11. **`.env.example` and docs.** Document `BILLING_ENFORCEMENT` (`off` disables enforcement on non-production only; unset means enforcement on).
12. **Typecheck** (`tsc`) and run every new script. State what could not be tested (real Vercel preview, hosted database, mobile).

### Files to Create/Modify
Create:
- `supabase/migrations/20261130000092_billing_foundation.sql`
- `src/features/billing/billing.state.ts`
- `src/features/billing/billing.repository.ts`
- `app/api/billing/status/route.ts`
- `scripts/test-billing-state.ts` and `scripts/test-fp172-billing-sql.*` (force-add)
- `documentation/dips/DIP-FP-172-FP-173.md` (the verbatim DIP, step 1)

Modify:
- `src/lib/auth/middleware.ts` (gate inside `withAuth`)
- `.env.example` (one documented variable)

Must stay untouched (show `git diff dev [branch] -- <file>` with zero output): `supabase/migrations/*` other than the new file; `src/features/invitations/*`; `src/features/members/service.ts`; any mobile file.

### Migration Files
One file, idempotent, validated locally, never applied remotely by Claude Code. Content (adjust names after verification):

```sql
-- FP-172 / FP-173: billing foundation. Additive. API-only access (FP-228).

-- 1. plans (not tenant-scoped, so no same-tenant trigger is needed)
CREATE TABLE IF NOT EXISTS public.plans (
  id                  TEXT PRIMARY KEY CHECK (id ~ '^[a-z][a-z0-9_]*$'),
  display_name        TEXT NOT NULL,
  member_limit        INTEGER CHECK (member_limit IS NULL OR member_limit > 0),
  monthly_price_cents INTEGER NOT NULL CHECK (monthly_price_cents >= 0),
  yearly_price_cents  INTEGER NOT NULL CHECK (yearly_price_cents  >= 0),
  sort_order          INTEGER NOT NULL
);
ALTER TABLE public.plans ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.plans FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.plans TO service_role;

INSERT INTO public.plans (id, display_name, member_limit, monthly_price_cents, yearly_price_cents, sort_order) VALUES
  ('starter',   'Starter',    75,  2500,  25000, 1),
  ('community', 'Community', 200,  4900,  49000, 2),
  ('growth',    'Growth',    500,  7900,  79000, 3),
  ('network',   'Network',  1500, 12900, 129000, 4)
ON CONFLICT (id) DO NOTHING;

-- 2. tenant billing columns + ONE-TIME backfill of every tenant that exists right now as FULL (free)
DO $$
DECLARE
  v_first_run BOOLEAN := NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'tenants' AND column_name = 'billing_status');
  r RECORD;
BEGIN
  ALTER TABLE public.tenants
    ADD COLUMN IF NOT EXISTS billing_status TEXT NOT NULL DEFAULT 'TRIALING'
      CHECK (billing_status IN ('TRIALING','ACTIVE','PAST_DUE','CANCELED')),
    ADD COLUMN IF NOT EXISTS trial_ends_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '30 days'),
    ADD COLUMN IF NOT EXISTS plan_id TEXT REFERENCES public.plans(id),
    ADD COLUMN IF NOT EXISTS billing_interval TEXT CHECK (billing_interval IN ('MONTH','YEAR')),
    ADD COLUMN IF NOT EXISTS current_period_end TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS past_due_since TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS stripe_customer_id TEXT,
    ADD COLUMN IF NOT EXISTS stripe_subscription_id TEXT,
    ADD COLUMN IF NOT EXISTS billing_override TEXT
      CHECK (billing_override IN ('FULL','GRACE','READ_ONLY','LOCKED')),
    ADD COLUMN IF NOT EXISTS billing_override_until TIMESTAMPTZ;

  IF v_first_run THEN
    FOR r IN SELECT id FROM public.tenants LOOP
      UPDATE public.tenants SET billing_override = 'FULL', billing_override_until = NULL WHERE id = r.id;
      PERFORM public.write_audit_log(r.id, 'tenant', r.id, 'billing_override_set', NULL,
        jsonb_build_object('billing_override', NULL, 'billing_override_until', NULL),
        jsonb_build_object('billing_override', 'FULL', 'billing_override_until', NULL));
    END LOOP;
  END IF;
END $$;

ALTER TABLE public.tenants DROP CONSTRAINT IF EXISTS tenants_billing_override_until_requires_override;
ALTER TABLE public.tenants ADD CONSTRAINT tenants_billing_override_until_requires_override
  CHECK (billing_override_until IS NULL OR billing_override IS NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tenants_stripe_customer
  ON public.tenants (stripe_customer_id) WHERE stripe_customer_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_tenants_stripe_subscription
  ON public.tenants (stripe_subscription_id) WHERE stripe_subscription_id IS NOT NULL;

-- 3. the single source of truth for "what can this community do right now"
CREATE OR REPLACE FUNCTION public.tenant_billing_state(p_tenant_id UUID, p_now TIMESTAMPTZ DEFAULT now())
RETURNS TEXT LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_catalog AS $$
DECLARE t public.tenants%ROWTYPE;
BEGIN
  SELECT * INTO t FROM public.tenants WHERE id = p_tenant_id;
  IF NOT FOUND THEN RETURN 'LOCKED'; END IF;
  IF t.billing_override IS NOT NULL
     AND (t.billing_override_until IS NULL OR t.billing_override_until > p_now) THEN
    RETURN t.billing_override;
  END IF;
  IF t.billing_status = 'ACTIVE'   THEN RETURN 'FULL'; END IF;
  IF t.billing_status = 'TRIALING' THEN
    RETURN CASE WHEN t.trial_ends_at > p_now THEN 'FULL' ELSE 'READ_ONLY' END;
  END IF;
  IF t.billing_status = 'PAST_DUE' THEN
    RETURN CASE WHEN t.past_due_since IS NULL OR t.past_due_since + interval '14 days' > p_now
                THEN 'GRACE' ELSE 'READ_ONLY' END;
  END IF;
  RETURN 'LOCKED';  -- CANCELED
END $$;
REVOKE EXECUTE ON FUNCTION public.tenant_billing_state(UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.tenant_billing_state(UUID, TIMESTAMPTZ) TO service_role;

-- 4. operator-only override (free period, forced state for testing). Audited with ids only.
CREATE OR REPLACE FUNCTION public.set_tenant_billing_override(
  p_tenant_id UUID, p_state TEXT, p_until TIMESTAMPTZ DEFAULT NULL)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog AS $$
DECLARE v_before JSONB; v_after JSONB;
BEGIN
  IF p_state IS NOT NULL AND p_state NOT IN ('FULL','GRACE','READ_ONLY','LOCKED') THEN
    RAISE EXCEPTION 'invalid billing override state';
  END IF;
  IF p_state IS NULL AND p_until IS NOT NULL THEN
    RAISE EXCEPTION 'an end date needs a state';
  END IF;
  SELECT jsonb_build_object('billing_override', billing_override, 'billing_override_until', billing_override_until)
    INTO v_before FROM public.tenants WHERE id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'tenant not found'; END IF;
  UPDATE public.tenants SET billing_override = p_state,
         billing_override_until = CASE WHEN p_state IS NULL THEN NULL ELSE p_until END
   WHERE id = p_tenant_id;
  v_after := jsonb_build_object('billing_override', p_state,
             'billing_override_until', CASE WHEN p_state IS NULL THEN NULL ELSE p_until END);
  IF v_before IS DISTINCT FROM v_after THEN
    PERFORM public.write_audit_log(p_tenant_id, 'tenant', p_tenant_id, 'billing_override_set', NULL, v_before, v_after);
  END IF;
END $$;
REVOKE EXECUTE ON FUNCTION public.set_tenant_billing_override(UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.set_tenant_billing_override(UUID, TEXT, TIMESTAMPTZ) TO service_role;
```

**What Atlas tested on a scratch PostgreSQL 16 (2026-11-30), and what he did not.** Tested: the SQL above applied twice with no error; the one-time backfill ran once (2 stand-in tenants became FULL, 2 audit rows, none on the second run); a tenant created afterwards gets TRIALING, a 30-day trial and no override; state results for trial before and after the end, past-due at 13 and 15 days, canceled, override with and without an expired end date, and an unknown tenant (LOCKED); invalid override inputs refused; an identical second override call writes no second audit row; `anon` and `authenticated` cannot execute either function or read `plans`, `service_role` can. NOT tested: the real `write_audit_log` and `audit_redact_identifiers`, the real `tenants` table with all 91 prior migrations, the TypeScript helpers, the gate. Claude Code must test those.

**Review points for Claude Code:** (a) confirm `write_audit_log` and `audit_redact_identifiers` accept entity `'tenant'` with `actor_id` NULL and keep the two override keys (G7); (b) confirm the `DO` block's `ADD COLUMN IF NOT EXISTS` with inline CHECK works on the local Postgres version; (c) apply the file twice on a scratch database and prove the second run changes nothing and writes no second backfill audit row.

**Apply order (Joseph):** the migration is additive and old code ignores it, but the new `withAuth` reads the new columns, so apply the migration to `fpdb-dev` BEFORE merging. Apply to `fpdb-prod` before the first web deployment that contains this code reaches production. Verification query for the SQL Editor (it may not show `RAISE NOTICE`):
```sql
SELECT t.name, t.billing_status, t.billing_override, public.tenant_billing_state(t.id) AS state FROM public.tenants t ORDER BY t.name;
```
Expected right after applying: every existing community shows override FULL and state FULL.

### Branch Name
`feature/FP-172-FP-173-billing-foundation`

### Commit Message
`FP-172, FP-173: add billing data model, access gate and operator override`

### Pull Request Description
Plain GitHub markdown, no widgets. It must: map behavior to each acceptance criterion of FP-172 that this part covers (tenant-level status field gating access server-side; trial defined; graceful degradation defined for past-due and canceled; no billing UI for members) and say which criteria are NOT covered here (Stripe checkout and webhook sync, invite-time billing check, Owner-only billing access); list deviations from this DIP with reasons; state the base (`dev`) and that the PR is not stacked; list what was not tested (real Vercel preview deployment, hosted database, mobile, concurrency); record the new error codes `BILLING_READ_ONLY` and `BILLING_LOCKED` as an addition to Engineering Spec section 6; report the findings of Implementation step 9. Manual steps for Joseph: (1) apply the migration to `fpdb-dev` in the SQL Editor and run the verification query; (2) merge into `dev`, wait for Vercel Ready; (3) in the SQL Editor run `SELECT public.set_tenant_billing_override('<riverside tenant id>', 'READ_ONLY', NULL);`, sign in to the web admin as a Riverside Admin and confirm that viewing works and saving a change is refused with a plain message; (4) run `SELECT public.set_tenant_billing_override('<riverside tenant id>', NULL, NULL);` to clear it, and confirm saving works again; (5) repeat with `'LOCKED'` and confirm that deleting your own test account is still possible.

### Jira Linkage
- PDEEpicID: FP-170
- PDEStoryID: FP-172, FP-173

### Stop Point
Save this DIP verbatim to `documentation/dips/DIP-FP-172-FP-173.md` and do not append executor notes, observations, or any other content to that file after the initial save. Executor observations belong exclusively in the PR description. Branch off current `dev` and open the PR with `gh pr create --base dev`; quote the base in your report and do NOT stack it on any other branch. Do not apply any migration to a remote database and do not merge: Joseph applies migrations after review, tests, and merges manually. Do not run git commands or deploy scripts in a folder Claude Code is using; Joseph waits for its report.

Include full diffs for every file in your completion report per Section 5, rule 13, not a summary. End the commit message and the PR description with the attribution lines your environment requires.
