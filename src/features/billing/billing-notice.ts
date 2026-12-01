// FP-282: the "access paused" notice shown in the web admin when the community is READ_ONLY or LOCKED.
// Pure (the one runtime import besides the billing constants is isAdminTier). WORKING TEXTS for the admin wording.

import {
  BILLING_LOCKED_MESSAGE,
  BILLING_READ_ONLY_MESSAGE,
  type BillingState,
} from '@/src/features/billing/billing.state';
import { SUPPORT_EMAIL } from '@/src/features/public-site/plans';
import { isAdminTier, type Role } from '@/src/lib/auth/middleware';

export interface BillingNoticeContent {
  kind: 'admin' | 'neutral';
  text: string;
  showEmail: boolean;
}

export const ADMIN_READ_ONLY_NOTICE = `Your community is read-only right now. To continue using FlockPulse, email ${SUPPORT_EMAIL}.`;
export const ADMIN_LOCKED_NOTICE = `Your community is not active right now. To restore access, email ${SUPPORT_EMAIL}.`;

// FULL and GRACE: no notice. READ_ONLY and LOCKED: the Admin sees how to continue (with the email);
// every other role sees the neutral message from billing.state.ts (no email, no prices).
export function billingNoticeFor(state: BillingState, role: Role): BillingNoticeContent | null {
  if (state !== 'READ_ONLY' && state !== 'LOCKED') return null;
  if (isAdminTier(role)) {
    return { kind: 'admin', text: state === 'READ_ONLY' ? ADMIN_READ_ONLY_NOTICE : ADMIN_LOCKED_NOTICE, showEmail: true };
  }
  return { kind: 'neutral', text: state === 'READ_ONLY' ? BILLING_READ_ONLY_MESSAGE : BILLING_LOCKED_MESSAGE, showEmail: false };
}
