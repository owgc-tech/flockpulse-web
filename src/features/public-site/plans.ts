// FP-282: the public plans and texts for the home and pricing pages. Pure: no React and no Next.js imports,
// so scripts/test-fp282-public-site.ts can test it directly. The prices must equal the `plans` seed in
// supabase/migrations/20261130000092_billing_foundation.sql (the test parses that file and compares).

export const SUPPORT_EMAIL = 'support@flockpulse.ca';
export const TRIAL_DAYS = 30;

export interface PublicPlan {
  id: 'starter' | 'community' | 'growth' | 'network';
  name: string;
  memberLimit: number;
  monthlyCents: number;
  yearlyCents: number;
}

export const PUBLIC_PLANS: readonly PublicPlan[] = [
  { id: 'starter', name: 'Starter', memberLimit: 75, monthlyCents: 2500, yearlyCents: 25000 },
  { id: 'community', name: 'Community', memberLimit: 200, monthlyCents: 4900, yearlyCents: 49000 },
  { id: 'growth', name: 'Growth', memberLimit: 500, monthlyCents: 7900, yearlyCents: 79000 },
  { id: 'network', name: 'Network', memberLimit: 1500, monthlyCents: 12900, yearlyCents: 129000 },
];

export const ENTERPRISE = {
  overMembers: 1500,
  text: 'Over 1,500 members: contact us',
} as const;

// Whole dollars with a thousands separator: 2500 -> "$25", 129000 -> "$1,290".
export function formatUsd(cents: number): string {
  return '$' + Math.round(cents / 100).toLocaleString('en-US');
}

// FINAL text (addendum to DIP-FP-282): home, pricing and founder step 1.
export const TRIAL_NOTICE =
  'Your free trial lasts 30 days, with no card needed, and then your community becomes read-only. To continue, contact FlockPulse by email at support@flockpulse.ca.';

// Shown above the plans (currency and unit); not one of the footnotes below.
export const PRICING_UNIT_NOTE = 'Prices are in US dollars (USD) and are per community.';

// WORKING TEXT (addendum to DIP-FP-282): Harvey may supply the final wording in the content swap.
export const PRICING_FOOTNOTES: readonly string[] = [
  'Yearly = 2 months free. Prices exclude applicable taxes.',
  'Every plan has every feature.',
  'Members counted = active members plus pending invitations.',
  'Not available to organizations based in Quebec.',
  'Cancel any time. You keep access to the end of the period you paid for. No refund, except within 14 days of your first payment. When the paid period ends after you cancel, your community is locked. We keep its data for 90 days and then delete it.',
  'If you do not continue, we delete your data 90 days after the trial ends, after emailing you first.',
];
