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
  name: 'Enterprise',
  overMembers: 1500,
} as const;

// Whole dollars with a thousands separator: 2500 -> "$25", 129000 -> "$1,290".
export function formatUsd(cents: number): string {
  return '$' + Math.round(cents / 100).toLocaleString('en-US');
}

// "(up to 75 members)": the part of a plan line after the name.
export function planLimitText(p: PublicPlan): string {
  return `(up to ${p.memberLimit.toLocaleString('en-US')} members)`;
}

// "US$25 a month or US$250 a year": the part of a plan line after the colon.
export function planPriceText(p: PublicPlan): string {
  return `US${formatUsd(p.monthlyCents)} a month or US${formatUsd(p.yearlyCents)} a year`;
}

// The whole line as the page shows it: "Starter (up to 75 members): US$25 a month or US$250 a year".
export function planLine(p: PublicPlan): string {
  return `${p.name} ${planLimitText(p)}: ${planPriceText(p)}`;
}

export const ENTERPRISE_LINE = `${ENTERPRISE.name} (over ${ENTERPRISE.overMembers.toLocaleString('en-US')} members): contact us`;

// FINAL text (addendum to DIP-FP-282): home, pricing and founder step 1.
export const TRIAL_NOTICE =
  'Your free trial lasts 30 days, with no card needed, and then your community becomes read-only. To continue, contact FlockPulse by email at support@flockpulse.ca.';

// Harvey's final pricing text (addendum 4 to DIP-FP-282), word for word. The page shows exactly these
// sentences, nothing added. The trial paragraph is TRIAL_NOTICE (the email in it may be a mailto link).
export const PRICING_HEADLINE = 'One price for your whole community. Members never pay.';
export const PRICING_INTRO =
  'Every plan has every feature. Administrators and Leaders count toward your member limit.';
export const PRICING_P1 =
  'A yearly plan gives you 2 months free. Prices exclude applicable taxes. Members counted are active members plus pending invitations.';
export const PRICING_P2 = TRIAL_NOTICE;
export const PRICING_P3 =
  'If you do not continue, we delete your data after 90 days of read-only access. We email you at least 14 days before.';
export const PRICING_P4 =
  'You can cancel at any time and keep access to the end of the period you paid for. No refund, except within 14 days of your first payment, or as the Subscription Agreement says. After a cancelled plan ends, your community is locked. We keep its data for 90 days and then delete it.';
export const PRICING_P5 =
  'FlockPulse is offered only to organizations based in Canada (outside Quebec) and the United States.';

// Paragraph 6 is plain text with five links; the page renders these labels as links, in this order.
export const PRICING_DOCUMENT_LINKS: ReadonlyArray<{ href: string; label: string }> = [
  { href: '/subscription-agreement', label: 'Subscription Agreement' },
  { href: '/data-processing-agreement', label: 'Data Processing Agreement' },
  { href: '/terms', label: 'Terms of Service' },
  { href: '/privacy', label: 'Privacy Policy' },
  { href: '/sub-processors', label: 'Sub-processors' },
];
export const PRICING_P6 =
  'Read the Subscription Agreement, Data Processing Agreement, Terms of Service, Privacy Policy and Sub-processors.';
