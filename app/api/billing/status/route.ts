import { NextRequest, NextResponse } from 'next/server';
import { withAuth, errorResponse } from '@/src/lib/auth/middleware';
import { computeBillingState, isEnforcementDisabled } from '@/src/features/billing/billing.state';
import { getTenantBillingRow } from '@/src/features/billing/billing.repository';

// GET /api/billing/status — FP-172: what this community can do right now, for every role.
// Returns { data: { state } } only (FULL, GRACE, READ_ONLY or LOCKED): no prices, no dates, no Stripe fields.
// Allowlisted in the billing gate, so it answers in every state. When enforcement is switched off (non-production
// only) the community effectively has full access, so it reports FULL.
export async function GET(req: NextRequest) {
  return withAuth(req, async (_, ctx) => {
    if (isEnforcementDisabled({ flag: process.env.BILLING_ENFORCEMENT, vercelEnv: process.env.VERCEL_ENV })) {
      return NextResponse.json({ data: { state: 'FULL' } });
    }
    try {
      const state = computeBillingState(await getTenantBillingRow(ctx.tenantId), new Date());
      return NextResponse.json({ data: { state } });
    } catch (err) {
      console.error('billing status: tenant lookup failed', {
        tenantId: ctx.tenantId,
        message: err instanceof Error ? err.message : String(err),
      });
      return errorResponse('INTERNAL_ERROR', 'Failed to read billing status', 500);
    }
  });
}
