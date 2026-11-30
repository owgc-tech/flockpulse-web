// FP-172 / FP-173: reads the billing columns of one tenant (service role, by primary key).
// Throws on a database error so the caller decides what to do (withAuth fails open and logs).
import { createClient } from '@supabase/supabase-js';
import { BILLING_COLUMNS, type TenantBillingRow } from './billing.state';

function serviceClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

// Returns null when no such tenant exists (computeBillingState turns that into LOCKED, as the SQL function does).
export async function getTenantBillingRow(tenantId: string): Promise<TenantBillingRow | null> {
  const { data, error } = await serviceClient()
    .from('tenants')
    .select(BILLING_COLUMNS)
    .eq('id', tenantId)
    .maybeSingle();
  if (error) throw error;
  return (data as TenantBillingRow | null) ?? null;
}
