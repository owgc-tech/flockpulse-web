/**
 * FP-249 legal pages tests (FP-287: all seven documents are final). Pure: reads the seven real files in content/legal/ and calls the helpers in
 * src/features/legal-pages/legal-content.ts. No network, no database (assertLocalDb with allowUnset, as the other pure scripts do).
 * NOT covered: the rendered HTML (checked separately by fetching `npm run dev:local`), dark mode, a phone.
 * Also run scripts/test-site-gate.ts (the gate must be unchanged).
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { GATE_PUBLIC_PATHS } from '../src/lib/site-gate';
import {
  hasUnfinishedMarkers,
  resolveLegalHref,
  stripChangeLog,
} from '../src/features/legal-pages/legal-content';
import { assertLocalDb } from './lib/assert-local-db';

// FP-263: pure script, no database; refuses only if a hosted URL is set in the environment.
assertLocalDb(undefined, { allowUnset: true });

let failed = 0;
function check(name: string, ok: boolean) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failed++;
}

const FILES = [
  'privacy-policy', 'terms-of-service', 'support-page', 'account-deletion-page',
  'subscription-agreement', 'data-processing-agreement', 'sub-processors',
] as const;
// What each stripped file must still end with. The first four are unchanged from FP-249 (the final texts of
// FP-287 still end the same way). The last three are read from Harvey's real files (FP-287): the Subscription
// Agreement ends with its price list, the DPA with its last safeguard, the Sub-processors list with the contact.
const ENDS_WITH: Record<(typeof FILES)[number], RegExp> = {
  'privacy-policy': /support@flockpulse\.ca[\s\S]*we will give you one\.\n$/,
  'terms-of-service': /support@flockpulse\.ca[\s\S]*we will give you one\.\n$/,
  'support-page': /\[Delete your account\]\(account-deletion-page\.md\)\n$/,
  'account-deletion-page': /\[support@flockpulse\.ca\]\(mailto:support@flockpulse\.ca\)\. Our Privacy Officer is Joseph Punzalan\.\n$/,
  'subscription-agreement': /\*\*Enterprise\*\* \(over 1,500 members\): contact us \(custom order form\)\.\n\nPrices exclude applicable taxes\.\n$/,
  'data-processing-agreement': /- Administrator and system actions are written to an audit log\.\n- We review security updates for our software every week\.\n$/,
  'sub-processors': /## 9\. Contact\n\nsupport@flockpulse\.ca\n$/,
};

const raw: Record<string, string> = {};
const stripped: Record<string, string> = {};
for (const f of FILES) {
  raw[f] = fs.readFileSync(path.join(process.cwd(), 'content', 'legal', `${f}.md`), 'utf8');
  stripped[f] = stripChangeLog(raw[f]);
}

// --- stripChangeLog on the four real files
for (const f of FILES) {
  check(`${f}: raw file has a "## Change log" section`, /^## Change log/m.test(raw[f]));
  check(`${f}: stripped text has no "Change log"`, !/change log/i.test(stripped[f]));
  check(`${f}: stripped text has no change-log table rows ("| 1.")`, !/^\| \d+\.\d+ \|/m.test(stripped[f]));
  check(`${f}: stripped text still ends with its contact / closing text`, ENDS_WITH[f].test(stripped[f]));
  check(`${f}: stripped text does not end with a dangling "---"`, !/---\s*$/.test(stripped[f]));
  check(`${f}: stripped text is a prefix of the file (nothing above the log was changed)`,
    raw[f].replace(/\r\n/g, '\n').startsWith(stripped[f].trimEnd()));
}
check('stripChangeLog: text without a change log is returned unchanged', stripChangeLog('# A\n\ntext\n') === '# A\n\ntext\n');
check('stripChangeLog: removes the trailing --- and the section',
  stripChangeLog('# A\n\ntext\n\n---\n\n## Change log\n\n| 1 | x |\n') === '# A\n\ntext\n');
check('stripChangeLog: a --- inside the text (not right before the log) is kept',
  stripChangeLog('a\n\n---\n\nb\n\n---\n\n## Change log\n\nz\n') === 'a\n\n---\n\nb\n');
check('stripChangeLog: CRLF input', !/change log/i.test(stripChangeLog('a\r\n\r\n---\r\n\r\n## Change log\r\n\r\nz\r\n')));

// --- resolveLegalHref
check('privacy-policy.md -> /privacy', resolveLegalHref('privacy-policy.md') === '/privacy');
check('terms-of-service.md -> /terms', resolveLegalHref('terms-of-service.md') === '/terms');
check('support-page.md -> /support', resolveLegalHref('support-page.md') === '/support');
check('account-deletion-page.md -> /delete-account', resolveLegalHref('account-deletion-page.md') === '/delete-account');
check('mailto: unchanged', resolveLegalHref('mailto:support@flockpulse.ca') === 'mailto:support@flockpulse.ca');
check('https: unchanged', resolveLegalHref('https://example.com/a') === 'https://example.com/a');
check('unknown value unchanged', resolveLegalHref('something-else.md') === 'something-else.md');
check("'constructor' (object key, not a link) unchanged", resolveLegalHref('constructor') === 'constructor');
check("'' unchanged", resolveLegalHref('') === '');

// --- hasUnfinishedMarkers
for (const f of FILES) {
  // Final text: the marker expectations moved to the go-live block below (none left above the change log).
}
check('hasUnfinishedMarkers: false for a sample without markers', !hasUnfinishedMarkers('# A\n\nAll done. [a link](x.md)\n'));
check('hasUnfinishedMarkers: true for [CHECK', hasUnfinishedMarkers('x [CHECK: y] z'));
// The change logs QUOTE the markers, which is why the check must run after stripChangeLog.
const quotedInLogs = FILES.filter((f) => hasUnfinishedMarkers(raw[f]) && raw[f].split('## Change log')[1]?.match(/\[TO DECIDE|\[CHECK/));
console.log(`INFO  files whose change log quotes a marker: ${quotedInLogs.join(', ') || 'none'}`);

// --- links
for (const f of FILES) {
  const hrefs = [...stripped[f].matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]);
  check(`${f}: no link still ends in .md after resolveLegalHref (${hrefs.length} links)`,
    hrefs.every((h) => !/\.md$/i.test(resolveLegalHref(h))));
  check(`${f}: every .md link is one of the four known files`,
    hrefs.filter((h) => /\.md$/i.test(h)).every((h) => resolveLegalHref(h) !== h));
}

// --- FP-249 follow-up: header logo and date lines (renderer)
const renderer = fs.readFileSync(path.join(process.cwd(), 'src', 'features', 'legal-pages', 'LegalPage.tsx'), 'utf8');
check('LegalPage source: header has the logo <img src="/flockpulse-logo.png" alt="FlockPulse">',
  /<img src="\/flockpulse-logo\.png" alt="FlockPulse"/.test(renderer));
check('LegalPage source: the logo sits on a white wrapper (bg-white) inside the Link to "/"',
  /<Link href="\/" className="[^"]*bg-white[^"]*">\s*<img src="\/flockpulse-logo\.png"/.test(renderer));
check('LegalPage source: no plain-text "FlockPulse" Link any more', !/<Link[^>]*>\s*FlockPulse\s*<\/Link>/.test(renderer));
check('LegalPage source: the p component has whitespace-pre-line',
  /p: \(\{ children \}\) => \(\s*<p className="[^"]*whitespace-pre-line/.test(renderer));
// Every paragraph (outside lists, tables, headings) with a single line break is an intended one: the date lines
// (and, in Support / Account Deletion, the "operated by" line followed by "Last updated").
// FP-287: the header block is 2 lines (Effective date, Last updated) in Terms and Privacy, and 3 lines in the other five
// (Support and Account Deletion: the "operated by" line first; the three new documents: Version first).
const HEADER_LINES: Record<(typeof FILES)[number], number> = {
  'privacy-policy': 2, 'terms-of-service': 2, 'support-page': 3, 'account-deletion-page': 3,
  'subscription-agreement': 3, 'data-processing-agreement': 3, 'sub-processors': 3,
};
for (const f of FILES) {
  const paras = stripped[f].replace(/\r\n/g, '\n').trimEnd().split(/\n{2,}/)
    .filter((b) => b.includes('\n') && !/^(#|\||---|\s*([-*+]|\d+\.) )/.test(b));
  const lines = paras[0]?.split('\n') ?? [];
  check(`${f}: the only paragraph containing a line break is the ${HEADER_LINES[f]}-line header paragraph ending in "Last updated" (found ${paras.length})`,
    paras.length === 1 && lines.length === HEADER_LINES[f] && /^\*\*Last updated:\*\*/.test(lines[lines.length - 1]) && /\*\*Effective date:\*\*/.test(paras[0]));
}

// Rendered output: reads the HTML that `npx next build` produced (run the build first).
const BUILT = path.join(process.cwd(), '.next', 'server', 'app');
if (!fs.existsSync(path.join(BUILT, 'privacy.html'))) {
  console.log('INFO  SKIPPED rendered-HTML checks: no .next build output (run `npx next build` first)');
} else {
  for (const page of ['privacy', 'terms', 'support', 'delete-account', 'subscription-agreement', 'data-processing-agreement', 'sub-processors']) {
    const html = fs.readFileSync(path.join(BUILT, `${page}.html`), 'utf8');
    const header = /<header[\s\S]*?<\/header>/.exec(html)?.[0] ?? '';
    check(`${page} (built): header has <img> with src="/flockpulse-logo.png" and alt="FlockPulse"`,
      /<img[^>]*src="\/flockpulse-logo\.png"/.test(header) && /alt="FlockPulse"/.test(header));
    check(`${page} (built): header has no plain-text "FlockPulse" link`, !/<a [^>]*>\s*FlockPulse\s*<\/a>/.test(header));
    check(`${page} (built): the logo link goes to "/"`, /<a [^>]*href="\/"[^>]*>\s*<img/.test(header));
    const para = /<p [^>]*>(?:(?!<\/p>)[\s\S])*Last updated(?:(?!<\/p>)[\s\S])*<\/p>/.exec(html)?.[0] ?? '';
    check(`${page} (built): the "Last updated" paragraph has whitespace-pre-line`, /class="[^"]*whitespace-pre-line/.test(para));
  }
  for (const page of ['privacy', 'terms']) {
    const html = fs.readFileSync(path.join(BUILT, `${page}.html`), 'utf8');
    const m = /<strong[^>]*>Effective date:<\/strong>([\s\S]*?)<strong[^>]*>Last updated:<\/strong>/.exec(html);
    check(`${page} (built): "Effective date" and "Last updated" are separated by a line break in the text`,
      !!m && m[1].includes('\n') && !m[1].includes('<br'));
  }
}

// --- FP-249 go-live: final text, no unfinished markers, exact date lines, cross-links
// FP-287: Harvey's wording: the real effective date is put in at release (a small docs-only change), so the
// effective-date line is a sentence for now. Version 1.0 on the three new documents.
const EFFECTIVE = '**Effective date:** the day this version is published on flockpulse.ca';
const UPDATED = '**Last updated:** 2026-11-30';
const DATE_LINES: Record<(typeof FILES)[number], string[]> = {
  'privacy-policy': [EFFECTIVE, UPDATED],
  'terms-of-service': [EFFECTIVE, UPDATED],
  'support-page': [EFFECTIVE, UPDATED],
  'account-deletion-page': [EFFECTIVE, UPDATED],
  'subscription-agreement': ['**Version:** 1.0', EFFECTIVE, UPDATED],
  'data-processing-agreement': ['**Version:** 1.0', EFFECTIVE, UPDATED],
  'sub-processors': ['**Version:** 1.0', EFFECTIVE, UPDATED],
};
for (const f of FILES) {
  check(`${f}: no unfinished marker in the stripped text`, !hasUnfinishedMarkers(stripped[f]));
  check(`${f}: no [TO DECIDE, no [CHECK and no [CONFIRM above the change log`,
    !stripped[f].includes('[TO DECIDE') && !stripped[f].includes('[CHECK') && !stripped[f].includes('[CONFIRM'));
  const dateLines = stripped[f].split('\n').filter((l) => /^\*\*(Version|Effective date|Last updated):\*\*/.test(l));
  check(`${f}: date lines are exactly ${JSON.stringify(DATE_LINES[f])}`,
    JSON.stringify(dateLines) === JSON.stringify(DATE_LINES[f]));
  check(`${f}: no carriage return in the file (LF only)`, !raw[f].includes('\r'));
}
check('terms-of-service links to privacy-policy.md', stripped['terms-of-service'].includes('](privacy-policy.md)'));
check('terms-of-service links to privacy-policy.md in section 1.4 and in section 11', (() => {
  const t = stripped['terms-of-service'];
  const p14 = t.split('\n').find((l) => l.startsWith('**1.4 ')) ?? '';
  const i11 = t.search(/^## 11\. /m);
  const rest11 = i11 === -1 ? '' : t.slice(i11 + 3);
  const n11 = rest11.search(/^## /m);
  const s11 = n11 === -1 ? rest11 : rest11.slice(0, n11);
  return p14.includes('](privacy-policy.md)') && s11.includes('](privacy-policy.md)');
})());
check('privacy-policy links to terms-of-service.md', stripped['privacy-policy'].includes('](terms-of-service.md)'));
check('GATE_PUBLIC_PATHS is exactly the four legal pages',
  JSON.stringify(GATE_PUBLIC_PATHS) === JSON.stringify(['/privacy', '/terms', '/support', '/delete-account']));

// --- FP-287: all seven documents are final (Harvey's v1.0 texts). The placeholders and the
// "This document is being finalized." checks are gone: the loops above now cover all seven files.
const SEVEN_ROUTES: Record<string, string> = {
  'privacy-policy': '/privacy', 'terms-of-service': '/terms', 'support-page': '/support',
  'account-deletion-page': '/delete-account', 'subscription-agreement': '/subscription-agreement',
  'data-processing-agreement': '/data-processing-agreement', 'sub-processors': '/sub-processors',
};
const NEW_THREE = ['subscription-agreement', 'data-processing-agreement', 'sub-processors'] as const;
check('seven documents in total, all final', FILES.length === 7 && Object.keys(SEVEN_ROUTES).length === 7 && FILES.every((f) => f in SEVEN_ROUTES));
for (const f of NEW_THREE) {
  check(`${f}: no "This document is being finalized." left`, !raw[f].includes('This document is being finalized.'));
  check(`${f}: starts with "# FlockPulse"`, /^# FlockPulse /.test(raw[f]));
}
for (const [doc, route] of Object.entries(SEVEN_ROUTES)) {
  check(`resolveLegalHref('${doc}.md') -> ${route}`, resolveLegalHref(`${doc}.md`) === route);
  const pageFile = path.join(process.cwd(), 'app', route.slice(1), 'page.tsx');
  const src = fs.existsSync(pageFile) ? fs.readFileSync(pageFile, 'utf8') : '';
  check(`${route}: page exists, force-static, renders <LegalPage doc="${doc}" />`,
    src.includes("export const dynamic = 'force-static';") && src.includes(`<LegalPage doc="${doc}" />`));
}
check('the three new routes are NOT in GATE_PUBLIC_PATHS (they go behind "coming soon" if the launch flag is off)',
  NEW_THREE.every((f) => !GATE_PUBLIC_PATHS.includes(SEVEN_ROUTES[f])));

// (a) the seven files equal the hashes in the DIP (file read as is, nothing normalized)
const SHA256: Record<(typeof FILES)[number], string> = {
  'account-deletion-page': 'f8eb660f7f777e6f96836bd4f744aa97f2ca57c6ba676ac4b063824072ba815d',
  'data-processing-agreement': '38462d13eef3eee74dd6a6029605880bbfd701707d411dc3235e7726701708bf',
  'privacy-policy': '9d77e4a752d8fb4aada054d180df4b414c0d52b9d69d3614ba79d230fa938726',
  'sub-processors': '48e3aca8ef01172b6555dbbbee8b8d9c7927a67ccc33d1e57369986a1f67028d',
  'subscription-agreement': '3734e90dadabbab3b0242bd425ff987a6fced71f334e3c9506596aa42993619d',
  'support-page': 'd5274d61903b24d117f0501fec9203fd87b219e771b333b76bf49185cde70cd7',
  'terms-of-service': '40f6be132ce6aba0001bb94cda8e45add90f0eeffce4ee59df07996f806b7cac',
};
for (const f of FILES) {
  const bytes = fs.readFileSync(path.join(process.cwd(), 'content', 'legal', `${f}.md`));
  check(`${f}.md is byte-identical to Harvey's file (SHA-256 ${SHA256[f].slice(0, 8)}...)`,
    createHash('sha256').update(bytes).digest('hex') === SHA256[f]);
}

// (b) every markdown link target in the seven files is one of the seven .md names, a mailto: or an https: address,
// and resolveLegalHref turns each .md target into its route
for (const f of FILES) {
  const targets = [...raw[f].matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]);
  const bad = targets.filter((t) => !(/^mailto:/.test(t) || /^https:/.test(t) || (/\.md$/.test(t) && `${t.replace(/\.md$/, '')}` in SEVEN_ROUTES)));
  check(`${f}: every link target is one of the seven .md names, a mailto: or an https: address (${targets.length} links)`,
    bad.length === 0, JSON.stringify(bad));
  const mdTargets = targets.filter((t) => /\.md$/.test(t));
  check(`${f}: resolveLegalHref turns each .md target into its route (${mdTargets.length} .md links)`,
    mdTargets.every((t) => resolveLegalHref(t) === SEVEN_ROUTES[t.replace(/\.md$/, '')]));
}

// (c) and (d): the unfinished-text rule, on synthetic strings (not on real files)
check('hasUnfinishedMarkers: [CONFIRM is caught', hasUnfinishedMarkers('x [CONFIRM y'));
const syntheticLog = '\n\n---\n\n## Change log\n\n- quotes [TO DECIDE] and [CHECK] and [CONFIRM] as history\n';
check('production rule: a marker ABOVE the change log is caught (LegalPage would call notFound())',
  ['[TO DECIDE x]', '[CHECK x]', '[CONFIRM x]'].every((m) => hasUnfinishedMarkers(stripChangeLog(`# A\n\n${m}${syntheticLog}`))));
check('production rule: markers only INSIDE the change log are removed first and do not count',
  !hasUnfinishedMarkers(stripChangeLog(`# A\n\nAll done.${syntheticLog}`)));
check('LegalPage still refuses unfinished text in production (rule untouched)',
  renderer.includes("process.env.VERCEL_ENV === 'production' && hasUnfinishedMarkers(markdown)") && renderer.includes('notFound();'));

// --- the site gate

console.log(failed === 0 ? '\nALL PASSED' : `\n${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
