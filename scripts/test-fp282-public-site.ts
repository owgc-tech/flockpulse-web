/**
 * FP-282 (web): public home and pricing pages, the three agreement pages, the agreements clickbox and the
 * organization legal name on founder registration, and the "access paused" notice in the admin shell.
 * Pure: reads source files as text and calls pure helpers. No network, no database
 * (assertLocalDb with allowUnset, as the other pure scripts do).
 * NOT covered: rendered pages in a browser (widths, dark mode, phone), the hosted preview, a real founder
 * registration (see test-fp282-agreements-sql.ts for the database side).
 */
import { readFileSync, existsSync } from 'node:fs';
import {
  ENTERPRISE, ENTERPRISE_LINE, PRICING_DOCUMENT_LINKS, PRICING_HEADLINE, PRICING_INTRO, PRICING_P1, PRICING_P2,
  PRICING_P3, PRICING_P4, PRICING_P5, PRICING_P6, PUBLIC_PLANS, SUPPORT_EMAIL, TRIAL_DAYS, TRIAL_NOTICE,
  formatUsd, planLine,
} from '../src/features/public-site/plans';
import * as plansModule from '../src/features/public-site/plans';
import { billingNoticeFor } from '../src/features/billing/billing-notice';
import {
  BILLING_LOCKED_MESSAGE, BILLING_READ_ONLY_MESSAGE, type BillingState,
} from '../src/features/billing/billing.state';
import { PUBLIC_FOOTER_LINKS } from '../src/components/public/PublicFooter';
import { resolveLegalHref } from '../src/features/legal-pages/legal-content';
import { GATE_PUBLIC_PATHS } from '../src/lib/site-gate';
import { assertLocalDb } from './lib/assert-local-db';

// FP-263: pure script, no database; refuses only if a hosted URL is set in the environment.
assertLocalDb(undefined, { allowUnset: true });

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? ` -- ${detail}` : ''}`);
  if (!ok) failed++;
}
const read = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const count = (s: string, needle: string) => s.split(needle).length - 1;

console.log('=== PUBLIC_PLANS equal the plans seed in migration 20261130000092');
const mig92 = read('supabase/migrations/20261130000092_billing_foundation.sql');
const insertAt = mig92.indexOf('INSERT INTO public.plans');
const seedBlock = mig92.slice(insertAt, mig92.indexOf(';', insertAt));
const seedRows = [...seedBlock.matchAll(/\(\s*'([a-z]+)'\s*,\s*'([^']+)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/g)]
  .map((m) => ({ id: m[1], name: m[2], memberLimit: Number(m[3]), monthlyCents: Number(m[4]), yearlyCents: Number(m[5]), sort: Number(m[6]) }))
  .sort((a, b) => a.sort - b.sort);
check('seed parsed: 4 rows', seedRows.length === 4, JSON.stringify(seedRows));
check('PUBLIC_PLANS has 4 plans', PUBLIC_PLANS.length === 4);
seedRows.forEach((r, i) => {
  const p = PUBLIC_PLANS[i];
  check(`${r.id}: id, name, member limit, monthly and yearly cents equal the seed`,
    !!p && p.id === r.id && p.name === r.name && p.memberLimit === r.memberLimit &&
    p.monthlyCents === r.monthlyCents && p.yearlyCents === r.yearlyCents, JSON.stringify([p, r]));
  check(`${r.id}: yearly is 10 times monthly`, !!p && p.yearlyCents === p.monthlyCents * 10);
});
check('ENTERPRISE: over 1,500 members, contact us', ENTERPRISE.overMembers === 1500 && ENTERPRISE_LINE === 'Enterprise (over 1,500 members): contact us');
check('largest plan limit equals the Enterprise threshold', PUBLIC_PLANS[PUBLIC_PLANS.length - 1].memberLimit === ENTERPRISE.overMembers);

console.log('\n=== formatUsd');
for (const [cents, want] of [[2500, '$25'], [4900, '$49'], [7900, '$79'], [12900, '$129'], [25000, '$250'], [49000, '$490'], [79000, '$790'], [129000, '$1,290'], [0, '$0']] as const) {
  check(`formatUsd(${cents}) = ${want}`, formatUsd(cents) === want, formatUsd(cents));
}

console.log('\n=== texts (final wording from the addendum)');
check('SUPPORT_EMAIL', SUPPORT_EMAIL === 'support@flockpulse.ca');
check('TRIAL_DAYS is 30', TRIAL_DAYS === 30);
check('TRIAL_NOTICE is the final text',
  TRIAL_NOTICE === 'Your free trial lasts 30 days, with no card needed, and then your community becomes read-only. To continue, contact FlockPulse by email at support@flockpulse.ca.');
// Addenda 3 and 4: no separate unit note and no footnote list any more; the pricing text is Harvey's final text.
check('no separate unit note and no footnote list: PRICING_UNIT_NOTE and PRICING_FOOTNOTES are not exported',
  !('PRICING_UNIT_NOTE' in plansModule) && !('PRICING_FOOTNOTES' in plansModule));
check('no public phone number anywhere in the pricing texts',
  !/\d{3}[-. )]\d{3}[-. ]\d{4}/.test(JSON.stringify([TRIAL_NOTICE, PRICING_P1, PRICING_P3, PRICING_P4, PRICING_P5])));

console.log('\n=== billingNoticeFor: state x role');
const ROLES = ['ADMIN', 'LEADER', 'MEMBER'] as const;
for (const state of ['FULL', 'GRACE'] as BillingState[]) {
  for (const role of ROLES) check(`${state} + ${role} -> null`, billingNoticeFor(state, role) === null);
}
for (const state of ['READ_ONLY', 'LOCKED'] as BillingState[]) {
  const constant = state === 'READ_ONLY' ? BILLING_READ_ONLY_MESSAGE : BILLING_LOCKED_MESSAGE;
  const a = billingNoticeFor(state, 'ADMIN');
  check(`${state} + ADMIN: admin kind, showEmail, text has ${SUPPORT_EMAIL} exactly once`,
    !!a && a.kind === 'admin' && a.showEmail === true && count(a.text, SUPPORT_EMAIL) === 1, JSON.stringify(a));
  for (const role of ['LEADER', 'MEMBER'] as const) {
    const n = billingNoticeFor(state, role);
    check(`${state} + ${role}: neutral kind, no email, text equals the billing.state.ts constant`,
      !!n && n.kind === 'neutral' && n.showEmail === false && n.text === constant && !n.text.includes('@'), JSON.stringify(n));
  }
}
check('admin READ_ONLY text', billingNoticeFor('READ_ONLY', 'ADMIN')?.text === 'Your community is read-only right now. To continue using FlockPulse, email support@flockpulse.ca.');
check('admin LOCKED text', billingNoticeFor('LOCKED', 'ADMIN')?.text === 'Your community is not active right now. To restore access, email support@flockpulse.ca.');
const noticeSrc = read('src/features/billing/billing-notice.ts');
check('billing-notice.ts reuses the two constants (does not retype them)',
  noticeSrc.includes('BILLING_READ_ONLY_MESSAGE') && noticeSrc.includes('BILLING_LOCKED_MESSAGE') &&
  !noticeSrc.includes('This community is read-only right now'));

console.log('\n=== admin shell layout');
const layout = read('app/admin/(shell)/layout.tsx');
check('imports BillingNotice, billingNoticeFor, computeBillingState, isEnforcementDisabled, getTenantBillingRow',
  ['BillingNotice from', 'billingNoticeFor', 'computeBillingState', 'isEnforcementDisabled', 'getTenantBillingRow'].every((s) => layout.includes(s)));
check('exactly one <BillingNotice notice={billingNoticeFor(state, role)} />', count(layout, '<BillingNotice notice={billingNoticeFor(state, role)} />') === 1);
const iBanner = layout.indexOf('<CommunityBanner');
const iNotice = layout.indexOf('<BillingNotice');
const iRow = layout.indexOf('<div className="flex flex-1 overflow-hidden">');
check('the notice sits after the banner block and before the sidebar row', iBanner >= 0 && iNotice > iBanner && iRow > iNotice);
check('<AdminFooter /> is still the last child of the outer div', /<AdminFooter \/>\s*<\/div>\s*\);\s*\}\s*$/.test(layout));
check('fails open: state starts FULL, lookup inside try, catch logs a fixed text', /let state: BillingState = 'FULL';\s*try \{/.test(layout) &&
  /catch \{\s*console\.error\('admin shell: billing lookup failed'\);/.test(layout));
check('the billing log line carries no ids', !/console\.error\('admin shell: billing lookup failed'[,)]\s*[a-zA-Z{]/.test(layout.replace("console.error('admin shell: billing lookup failed');", '')));
check('enforcement switch is honored (BILLING_ENFORCEMENT and VERCEL_ENV)', layout.includes('process.env.BILLING_ENFORCEMENT') && layout.includes('process.env.VERCEL_ENV'));
check('the billing block comes after the acceptance redirect', layout.indexOf("redirect('/accept-terms')") < layout.indexOf("let state: BillingState"));
check("redirect('/login') still present 2 times, redirect('/accept-terms') once", count(layout, "redirect('/login')") === 2 && count(layout, "redirect('/accept-terms')") === 1);
const bn = read('src/components/admin/BillingNotice.tsx');
check('BillingNotice: server component, role="status", mailto link, renders null without a notice',
  !/['"]use client['"]/.test(bn) && bn.includes('role="status"') && bn.includes('mailto:') && bn.includes('if (!notice) return null;'));

console.log('\n=== founder registration form, checkbox, action, service');
const form = read('app/register/founder/complete/FounderCompleteForm.tsx');
check('form: third state acceptAgreements', form.includes('const [acceptAgreements, setAcceptAgreements] = useState(false);'));
check('form: submit disabled until all three boxes are ticked',
  /disabled=\{isPending \|\| !sessionToken \|\| !confirmAdult \|\| !acceptTerms \|\| !acceptAgreements\}/.test(form));
check('form: renders AcceptAgreementsCheckbox under the other two',
  form.indexOf('<ConfirmAdultCheckbox') < form.indexOf('<AcceptTermsCheckbox') && form.indexOf('<AcceptTermsCheckbox') < form.indexOf('<AcceptAgreementsCheckbox'));
check("form: required text field \"Organization's legal name\" (name, required, maxLength 200)",
  form.includes('name="organizationLegalName"') && /name="organizationLegalName" type="text" required maxLength=\{200\}/.test(form) && form.includes("Organization&apos;s legal name"));
check('form: helper line under the "Organization\'s legal name" field (informal groups), linked with aria-describedby',
  form.includes('If you are an informal group, use the name your group goes by. You do not need to enter your own name.') &&
  form.includes('aria-describedby="organizationLegalNameHelp"') && form.includes('id="organizationLegalNameHelp"') &&
  form.indexOf('organizationLegalNameHelp') > form.indexOf('name="organizationLegalName"') &&
  form.indexOf('id="organizationLegalNameHelp"') < form.indexOf('<ConfirmAdultCheckbox'));
const inventory = read('documentation/legal/DATA-INVENTORY.md');
const inventoryRow = inventory.split('\n').find((l) => l.startsWith('| `tenant_agreement_acceptances`')) ?? '';
check('DATA-INVENTORY.md: a row for tenant_agreement_acceptances (organization legal name and member id, no person name or email)',
  inventoryRow.includes('organization_legal_name') && inventoryRow.includes('accepted_by_member_id') &&
  inventoryRow.includes('No person name and no email is stored in this table'), inventoryRow.slice(0, 80));
const boxes = read('src/features/legal/LegalCheckboxes.tsx');
check('checkbox: name="acceptAgreements" required', /name="acceptAgreements" required/.test(boxes));
check('checkbox: final wording', boxes.includes('for my organization, I have authority to do so, and my organization is based in Canada (outside Quebec) or the United States.'));
check('checkbox: both names are links to the two pages, new tab',
  /href="\/subscription-agreement" target="_blank" rel="noopener noreferrer"/.test(boxes) && /href="\/data-processing-agreement" target="_blank" rel="noopener noreferrer"/.test(boxes));
check('the other two checkboxes are unchanged (texts present)', boxes.includes('I accept the <TermsLinks />.') && boxes.includes('I confirm I am 18 or older.'));
const actions = read('app/register/founder/complete/actions.ts');
check("action: reads acceptAgreements === 'on' and organizationLegalName (trimmed)", actions.includes("formData.get('acceptAgreements') === 'on'") && actions.includes("(formData.get('organizationLegalName') as string)?.trim()"));
check('action: refuses a missing box with the exact message',
  actions.includes("if (!acceptAgreements) return { error: 'Please accept the Subscription Agreement and the Data Processing Agreement.' };"));
check('action: refuses an empty or over-200-character organization name', actions.includes('if (!organizationLegalName)') && actions.includes('organizationLegalName.length > 200'));
check('action: maps AGREEMENTS_NOT_ACCEPTED and ORGANIZATION_NAME_INVALID', actions.includes("code === 'AGREEMENTS_NOT_ACCEPTED'") && actions.includes("code === 'ORGANIZATION_NAME_INVALID'"));
const svcSrc = read('src/features/founder-registration/founder-registration.service.ts');
check('service: sends p_accept_agreements and p_organization_legal_name', svcSrc.includes('p_accept_agreements: params.acceptAgreements') && svcSrc.includes('p_organization_legal_name: params.organizationLegalName'));
check("service: 'Subscription Agreement' is mapped BEFORE 'accept the Terms' and the other texts",
  svcSrc.indexOf("includes('Subscription Agreement')") >= 0 &&
  svcSrc.indexOf("includes('Subscription Agreement')") < svcSrc.indexOf("includes('already registered')") &&
  svcSrc.indexOf("includes('Subscription Agreement')") < svcSrc.indexOf("includes('accept the Terms')") &&
  svcSrc.indexOf("includes('Organization legal name')") < svcSrc.indexOf("includes('confirm you are 18')"));
const inviteForm = read('app/register/complete/CompleteProfileForm.tsx');
check('invited-member registration never shows the new box or the organization name',
  !/Agreements|organizationLegalName/.test(inviteForm) && !/Agreements|organizationLegalName/.test(read('app/register/complete/actions.ts')));
const migration = read('supabase/migrations/20261130000093_agreement_acceptance.sql');
const newTexts = [
  'You must accept the Subscription Agreement and the Data Processing Agreement',
  'Organization legal name is required (1 to 200 characters)',
];
check('migration: raises both new error texts', newTexts.every((t) => migration.includes(`RAISE EXCEPTION '${t}'`)));
check('migration: the new error texts avoid "accept the Terms" and "confirm you are 18" (the service maps errors by text)',
  newTexts.every((t) => !t.includes('accept the Terms') && !t.includes('confirm you are 18')));

console.log('\n=== public pages');
const home = read('app/page.tsx');
check('home: signed-in users with a community go to /admin/community', home.includes("redirect('/admin/community')") && home.includes('app_metadata?.tenant_id'));
check('home: redirect is outside the try block (so redirect() is not swallowed)', home.indexOf("redirect('/admin/community')") > home.lastIndexOf('} catch {'));
check('home: buttons to /register/founder, /pricing, /login', ['/register/founder', '/pricing', '/login'].every((h) => home.includes(`href="${h}"`)));
check('home: the button text', home.includes('Start your community, free for 30 days'));
check('home: shows TRIAL_NOTICE and the footer', home.includes('{TRIAL_NOTICE}') && home.includes('<PublicFooter />'));
check('home: metadata title "FlockPulse"', home.includes("title: 'FlockPulse'"));
// The DIP's sentence says "formation progress"; the repo's neutral-wording guard (test-fp213-wording) forbids that
// word in user-visible text, so the page uses "member progress" (the admin menu label). Reported in the PR.
check('home: the product sentence (neutral wording: "member progress")',
  home.includes('Plan events, collect RSVPs, record attendance and follow member progress for your community.'));
check('home: no user-visible "formation" (FP-213 neutral wording)', !/formation/i.test(home));
const pricing = read('app/pricing/page.tsx');
check('pricing: force-static, title "Pricing | FlockPulse"', pricing.includes("export const dynamic = 'force-static';") && pricing.includes("title: 'Pricing | FlockPulse'"));
check('pricing: link to /register/founder and "Start your community"', pricing.includes('href="/register/founder"') && pricing.includes('Start your community'));
check('pricing: the trial email is a mailto link', pricing.includes('mailto:${SUPPORT_EMAIL}'));
check('pricing: removed in addendum 4 (no footnote list, no "To continue after your trial" line, no "Documents" block)',
  !pricing.includes('PRICING_FOOTNOTES') && !pricing.includes('To continue after your trial') &&
  !pricing.includes('Documents') && !pricing.includes('PUBLIC_FOOTER_LINKS') && !pricing.includes('PRICING_UNIT_NOTE') &&
  !/US dollars|per community/.test(pricing));
check('pricing: every plan shows its words from PUBLIC_PLANS (name, limit, "US$" prices)',
  pricing.includes('PUBLIC_PLANS.map') && pricing.includes('planLimitText(p)') && pricing.includes('planPriceText(p)'));

console.log("\n=== pricing page text: Harvey's final text, word for word (addendum 4)");
// Written out here on purpose (not imported), so a change to the constants cannot hide a change to the text.
const EXPECTED_PLAN_LINES = [
  'Starter (up to 75 members): US$25 a month or US$250 a year',
  'Community (up to 200 members): US$49 a month or US$490 a year',
  'Growth (up to 500 members): US$79 a month or US$790 a year',
  'Network (up to 1,500 members): US$129 a month or US$1,290 a year',
  'Enterprise (over 1,500 members): contact us',
];
const EXPECTED_HEADLINE = 'One price for your whole community. Members never pay.';
const EXPECTED_LINE = 'Every plan has every feature. Administrators and Leaders count toward your member limit.';
const EXPECTED_PARAGRAPHS = [
  'A yearly plan gives you 2 months free. Prices exclude applicable taxes. Members counted are active members plus pending invitations.',
  'Your free trial lasts 30 days, with no card needed, and then your community becomes read-only. To continue, contact FlockPulse by email at support@flockpulse.ca.',
  'If you do not continue, we delete your data after 90 days of read-only access. We email you at least 14 days before.',
  'You can cancel at any time and keep access to the end of the period you paid for. No refund, except within 14 days of your first payment, or as the Subscription Agreement says. After a cancelled plan ends, your community is locked. We keep its data for 90 days and then delete it.',
  'FlockPulse is offered only to organizations based in Canada (outside Quebec) and the United States.',
  'Read the Subscription Agreement, Data Processing Agreement, Terms of Service, Privacy Policy and Sub-processors.',
];
check('constants: headline and intro line', PRICING_HEADLINE === EXPECTED_HEADLINE && PRICING_INTRO === EXPECTED_LINE);
check('constants: the five plan lines (name, limit, US$ prices)',
  JSON.stringify([...PUBLIC_PLANS.map(planLine), ENTERPRISE_LINE]) === JSON.stringify(EXPECTED_PLAN_LINES),
  JSON.stringify([...PUBLIC_PLANS.map(planLine), ENTERPRISE_LINE]));
check('constants: the six paragraphs',
  JSON.stringify([PRICING_P1, PRICING_P2, PRICING_P3, PRICING_P4, PRICING_P5, PRICING_P6]) === JSON.stringify(EXPECTED_PARAGRAPHS));
check('paragraph 6 links: /subscription-agreement, /data-processing-agreement, /terms, /privacy, /sub-processors, in that order',
  JSON.stringify(PRICING_DOCUMENT_LINKS.map((l) => l.href)) === JSON.stringify(['/subscription-agreement', '/data-processing-agreement', '/terms', '/privacy', '/sub-processors']));
check('paragraph 6 link labels read as the sentence',
  `Read the ${PRICING_DOCUMENT_LINKS.slice(0, -1).map((l) => l.label).join(', ')} and ${PRICING_DOCUMENT_LINKS[PRICING_DOCUMENT_LINKS.length - 1].label}.` === EXPECTED_PARAGRAPHS[5]);
check('paragraph 2 is the trial notice (home, pricing and founder step 1 share one text)', PRICING_P2 === TRIAL_NOTICE);

// The rendered page: reads the HTML that `npx next build` produced (run the build first).
const builtPricing = '.next/server/app/pricing.html';
if (!existsSync(builtPricing)) {
  console.log('INFO  SKIPPED rendered-page checks: no .next build output (run `npx next build` first)');
} else {
  const html = readFileSync(builtPricing, 'utf8');
  const mainHtml = /<main[^>]*>([\s\S]*?)<\/main>/.exec(html)?.[1] ?? '';
  const text = mainHtml
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\/(p|h1|h2|section|div|li)>/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&#x27;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
  const sentences = [EXPECTED_HEADLINE, EXPECTED_LINE, ...EXPECTED_PLAN_LINES, ...EXPECTED_PARAGRAPHS];
  for (const s of sentences) check(`rendered page contains exactly: "${s.length > 70 ? s.slice(0, 67) + '...' : s}"`, text.includes(s));
  check('rendered <main> is exactly the texts in order plus the "Start your community" button, nothing added',
    text === [...sentences, 'Start your community'].join(' '), text);
  const order = sentences.map((s) => text.indexOf(s));
  check('the sentences appear in the order Harvey wrote them', order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1])));
  for (const l of PRICING_DOCUMENT_LINKS) check(`rendered page links "${l.label}" to ${l.href}`, new RegExp(`<a [^>]*href="${l.href}"[^>]*>${l.label}</a>`).test(mainHtml));
  check('rendered page: the email is a mailto link', mainHtml.includes('href="mailto:support@flockpulse.ca"'));
  check('rendered page: button to /register/founder', /<a [^>]*href="\/register\/founder"[^>]*>Start your community<\/a>/.test(mainHtml));
}
check('founder step 1 page shows TRIAL_NOTICE', read('app/register/founder/page.tsx').includes('{TRIAL_NOTICE}'));
check('footer: exactly 6 legal links, in order', JSON.stringify(PUBLIC_FOOTER_LINKS.map((l) => [l.href, l.label])) === JSON.stringify([
  ['/privacy', 'Privacy Policy'], ['/terms', 'Terms of Service'], ['/subscription-agreement', 'Subscription Agreement'],
  ['/data-processing-agreement', 'Data Processing Agreement'], ['/sub-processors', 'Sub-processors'], ['/support', 'Help & Support'],
]));
const foot = read('src/components/public/PublicFooter.tsx');
check('footer: mailto support address, server component', foot.includes('mailto:${SUPPORT_EMAIL}') && !/['"]use client['"]/.test(foot));
const head = read('src/components/public/PublicHeader.tsx');
check('header: logo link to "/", Pricing, Log in; server component',
  head.includes('<Link href="/"') && head.includes('href="/pricing"') && head.includes('href="/login"') && !/['"]use client['"]/.test(head));

console.log('\n=== agreement pages and legal loader');
for (const [slug, doc, title] of [
  ['subscription-agreement', 'subscription-agreement', 'Subscription Agreement | FlockPulse'],
  ['data-processing-agreement', 'data-processing-agreement', 'Data Processing Agreement | FlockPulse'],
  ['sub-processors', 'sub-processors', 'Sub-processors | FlockPulse'],
] as const) {
  const page = read(`app/${slug}/page.tsx`);
  check(`/${slug}: force-static, title, <LegalPage doc="${doc}" />`,
    page.includes("export const dynamic = 'force-static';") && page.includes(`title: '${title}'`) && page.includes(`<LegalPage doc="${doc}" />`));
  // FP-287: the final texts are in. The file exists, starts with "# FlockPulse", and is no placeholder any more.
  check(`content/legal/${slug}.md exists, starts with "# FlockPulse", and no longer says "This document is being finalized."`,
    existsSync(`content/legal/${slug}.md`) && read(`content/legal/${slug}.md`).startsWith('# FlockPulse') &&
    !read(`content/legal/${slug}.md`).includes('This document is being finalized.'));
  check(`resolveLegalHref('${slug}.md') -> /${slug}`, resolveLegalHref(`${slug}.md`) === `/${slug}`);
}
const lp = read('src/features/legal-pages/LegalPage.tsx');
check("LegalPage still 404s unfinished text in production (rule untouched)", lp.includes("process.env.VERCEL_ENV === 'production' && hasUnfinishedMarkers(markdown)") && lp.includes('notFound();'));
check('GATE_PUBLIC_PATHS is still exactly the four paths (the new pages are NOT added)',
  JSON.stringify(GATE_PUBLIC_PATHS) === JSON.stringify(['/privacy', '/terms', '/support', '/delete-account']));

console.log(failed === 0 ? '\nALL PASSED' : `\n${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
