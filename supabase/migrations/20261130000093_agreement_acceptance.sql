-- FP-282 (ADDITIVE; apply BEFORE the web code is merged): the community accepts the Subscription Agreement and
-- the Data Processing Agreement when it registers.
--
-- 1. legal_document_versions: two more effective dates, subscription_effective_date and dpa_effective_date. The
--    existing row is filled with the day this migration is applied (Toronto). When Harvey's texts are published,
--    set BOTH dates with ONE statement:
--      UPDATE public.legal_document_versions
--         SET subscription_effective_date = DATE 'YYYY-MM-DD', dpa_effective_date = DATE 'YYYY-MM-DD', updated_at = now()
--       WHERE id;
--    These two dates do NOT feed member_acceptance_required() (that function is not touched): changing them does
--    not send members to the one-time acceptance screen.
-- 2. tenant_agreement_acceptances: one row per community per pair of effective dates, written by the founder
--    registration function in the same transaction as the tenant. Same-tenant trigger, rows are immutable
--    (UPDATE refused), DELETE stays allowed (closing a Community deletes its data by hand). No policies, nothing
--    granted to anon or authenticated (API-only rule, FP-228).
--    The row also holds organization_legal_name (the legal name of the organization, typed by the founder; 1 to
--    200 characters after trimming). No person name and no email is stored in this table: member ids only.
-- 3. create_tenant_and_founding_admin(): a NEW 10-argument overload with p_accept_agreements and
--    p_organization_legal_name (the last two, no defaults).
--    It is the CURRENT definition (20261121000090 section 5) with only three changes: the two parameters, the
--    agreements and organization-name checks right after the terms check, and the tenant_agreement_acceptances
--    row. The OLD
--    8-argument function is NOT dropped or changed: code that is still deployed keeps working until this
--    code is merged. Dropping it is a follow-up ticket.
-- Idempotent: safe to apply twice.

-- ==============================================================
-- SECTION 1: two more effective dates on legal_document_versions
-- ==============================================================

ALTER TABLE public.legal_document_versions
  ADD COLUMN IF NOT EXISTS subscription_effective_date DATE NOT NULL DEFAULT ((now() AT TIME ZONE 'America/Toronto')::date);
ALTER TABLE public.legal_document_versions
  ADD COLUMN IF NOT EXISTS dpa_effective_date DATE NOT NULL DEFAULT ((now() AT TIME ZONE 'America/Toronto')::date);

-- ==============================================================
-- SECTION 2: tenant_agreement_acceptances
-- ==============================================================

CREATE TABLE IF NOT EXISTS public.tenant_agreement_acceptances (
    id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id                   UUID NOT NULL REFERENCES tenants(id),
    accepted_by_member_id       UUID NOT NULL REFERENCES members(id),
    subscription_effective_date DATE NOT NULL,
    dpa_effective_date          DATE NOT NULL,
    organization_legal_name     TEXT NOT NULL CHECK (char_length(btrim(organization_legal_name)) BETWEEN 1 AND 200),
    accepted_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, subscription_effective_date, dpa_effective_date)
);

ALTER TABLE public.tenant_agreement_acceptances ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tenant_agreement_acceptances FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tenant_agreement_acceptances TO service_role;

CREATE OR REPLACE FUNCTION public.validate_tenant_agreement_acceptance_scope()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM members WHERE id = NEW.accepted_by_member_id AND tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'tenant_agreement_acceptances.accepted_by_member_id % does not belong to tenant %', NEW.accepted_by_member_id, NEW.tenant_id;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.validate_tenant_agreement_acceptance_scope() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trigger_validate_tenant_agreement_acceptance_scope ON public.tenant_agreement_acceptances;
CREATE TRIGGER trigger_validate_tenant_agreement_acceptance_scope
BEFORE INSERT OR UPDATE ON public.tenant_agreement_acceptances
FOR EACH ROW EXECUTE FUNCTION public.validate_tenant_agreement_acceptance_scope();

CREATE OR REPLACE FUNCTION public.refuse_tenant_agreement_acceptance_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'tenant_agreement_acceptances rows cannot be changed';
END;
$$;
REVOKE EXECUTE ON FUNCTION public.refuse_tenant_agreement_acceptance_update() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trigger_refuse_tenant_agreement_acceptance_update ON public.tenant_agreement_acceptances;
CREATE TRIGGER trigger_refuse_tenant_agreement_acceptance_update
BEFORE UPDATE ON public.tenant_agreement_acceptances
FOR EACH ROW EXECUTE FUNCTION public.refuse_tenant_agreement_acceptance_update();

-- ==============================================================
-- SECTION 3: create_tenant_and_founding_admin() with 10 arguments (new overload; the 8-argument one stays)
-- Copy of 20261121000090 section 5, changed ONLY in: (a) the two new last parameters p_accept_agreements and
-- p_organization_legal_name, (b) the agreements check and the organization-name check after the terms check,
-- (c) the tenant_agreement_acceptances row (with the trimmed organization name) after the member_acceptances row. Grants as before (runs with the founder's own token: authenticated + service_role).
-- ==============================================================

CREATE OR REPLACE FUNCTION public.create_tenant_and_founding_admin(
    p_community_name  TEXT,
    p_description     TEXT,
    p_first_name      TEXT,
    p_last_name       TEXT,
    p_gender          TEXT,
    p_marital_status  TEXT,
    p_confirm_18      BOOLEAN,
    p_accept_terms    BOOLEAN,
    p_accept_agreements BOOLEAN,
    p_organization_legal_name TEXT
)
RETURNS TABLE (tenant_id UUID, member_id UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
    v_tenant_id UUID;
    v_member_id UUID;
    v_email     TEXT;
BEGIN
    IF p_confirm_18 IS NOT TRUE THEN
        RAISE EXCEPTION 'You must confirm you are 18 or older';
    END IF;
    IF p_accept_terms IS NOT TRUE THEN
        RAISE EXCEPTION 'You must accept the Terms of Service and the Privacy Policy';
    END IF;
    IF p_accept_agreements IS NOT TRUE THEN
        RAISE EXCEPTION 'You must accept the Subscription Agreement and the Data Processing Agreement';
    END IF;
    IF p_organization_legal_name IS NULL OR char_length(btrim(p_organization_legal_name)) NOT BETWEEN 1 AND 200 THEN
        RAISE EXCEPTION 'Organization legal name is required (1 to 200 characters)';
    END IF;

    -- Defensive duplicate-registration check. The members.user_id UNIQUE constraint
    -- would also block this, but a raw constraint violation gives a cryptic message.
    IF EXISTS (SELECT 1 FROM members WHERE user_id = auth.uid()) THEN
        RAISE EXCEPTION 'This account is already registered to a community';
    END IF;

    SELECT email INTO v_email FROM auth.users WHERE id = auth.uid();

    -- Create the tenant.
    -- attendance_window_hours intentionally omitted — column DEFAULT 24 applies.
    -- description is included; NULL is valid (founder may leave it blank).
    INSERT INTO tenants (name, description)
    VALUES (p_community_name, p_description)
    RETURNING id INTO v_tenant_id;

    -- Create the founding admin member row.
    INSERT INTO members (
        tenant_id, user_id, email, first_name, last_name, role,
        gender, marital_status
    )
    VALUES (
        v_tenant_id, auth.uid(), v_email, p_first_name, p_last_name, 'ADMIN',
        p_gender, p_marital_status
    )
    RETURNING id INTO v_member_id;

    -- Record the acceptance (current effective dates) in the same transaction.
    INSERT INTO member_acceptances (
        tenant_id, member_id, terms_effective_date, privacy_effective_date, confirmed_18_plus
    )
    SELECT v_tenant_id, v_member_id, v.terms_effective_date, v.privacy_effective_date, TRUE
    FROM legal_document_versions v;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'legal_document_versions has no row';
    END IF;

    -- Record the community's acceptance of the Subscription Agreement and the DPA (current effective dates)
    -- in the same transaction (FP-282).
    INSERT INTO tenant_agreement_acceptances (
        tenant_id, accepted_by_member_id, subscription_effective_date, dpa_effective_date, organization_legal_name
    )
    SELECT v_tenant_id, v_member_id, v.subscription_effective_date, v.dpa_effective_date, btrim(p_organization_legal_name)
    FROM legal_document_versions v;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'legal_document_versions has no row';
    END IF;

    -- Two audit entries: one per mutated row (FP-48 granularity).
    -- Both use v_member_id as actor — written after member INSERT so the id is available.
    PERFORM write_audit_log(
        v_tenant_id, 'tenant', v_tenant_id, 'create',
        v_member_id, NULL,
        to_jsonb((SELECT t FROM tenants t WHERE t.id = v_tenant_id))
    );
    PERFORM write_audit_log(
        v_tenant_id, 'member', v_member_id, 'register',
        v_member_id, NULL,
        to_jsonb((SELECT m FROM members m WHERE m.id = v_member_id))
    );

    RETURN QUERY SELECT v_tenant_id, v_member_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_tenant_and_founding_admin(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, BOOLEAN, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_tenant_and_founding_admin(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, BOOLEAN, TEXT) TO authenticated, service_role;
