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
