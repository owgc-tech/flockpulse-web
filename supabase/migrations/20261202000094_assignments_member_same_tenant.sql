-- ==============================================================
-- FP-292 (F-03 of the FP-174 internal security review): assignments.member_id must
-- belong to the same tenant as the assignment row.
--
-- Replaces the validate_assignment_tenant() definition from migration
-- 20261004000079 with EXACTLY that definition plus one new block, placed first:
-- the member_id same-tenant check. The group_id and leader_member_id blocks, their
-- messages, LANGUAGE, SECURITY DEFINER and search_path are unchanged. The trigger
-- trigger_validate_assignment_tenant (migration 20260712000035) already points at this
-- function by name, so it is not recreated, and grants are not touched.
--
-- Purely additive hardening. Safe to run twice (CREATE OR REPLACE). Modifies and
-- deletes no data. Existing rows are NOT re-validated by a trigger change; the trigger
-- only checks rows inserted or updated from now on.
-- ==============================================================

CREATE OR REPLACE FUNCTION public.validate_assignment_tenant()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $function$
BEGIN
  -- FP-292: the assigned member must belong to the same tenant as the row.
  -- Applies to every row (including soft-deleted); a bare foreign key only proves the row exists.
  IF NOT EXISTS (
    SELECT 1 FROM members m
    WHERE m.id = NEW.member_id AND m.tenant_id = NEW.tenant_id
  ) THEN
    RAISE EXCEPTION 'CROSS_TENANT_ACCESS: member_id % does not belong to tenant %', NEW.member_id, NEW.tenant_id;
  END IF;

  IF NEW.group_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM groups g
      WHERE g.id = NEW.group_id AND g.tenant_id = NEW.tenant_id
    ) THEN
      RAISE EXCEPTION 'CROSS_TENANT_ACCESS: group_id % does not belong to tenant %', NEW.group_id, NEW.tenant_id;
    END IF;
  END IF;

  IF NEW.leader_member_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM members m
      WHERE m.id = NEW.leader_member_id
        AND m.tenant_id = NEW.tenant_id
        AND (NEW.deleted_at IS NOT NULL OR m.deleted_at IS NULL)
    ) THEN
      RAISE EXCEPTION 'CROSS_TENANT_ACCESS: leader_member_id % does not belong to tenant % or is inactive', NEW.leader_member_id, NEW.tenant_id;
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;
