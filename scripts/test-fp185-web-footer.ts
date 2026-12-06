/**
 * FP-185 (web): the admin footer with the Privacy Policy, Terms of Service and Help & Support links.
 * Reads the component and the layout as text and asserts on them: no network, no database
 * (assertLocalDb with allowUnset, as the other pure scripts do).
 * NOT covered: the rendered footer in a browser (widths, dark mode, short windows), the hosted preview.
 */
import { readFileSync } from 'node:fs';
import { ADMIN_FOOTER_LINKS } from '../src/components/admin/AdminFooter';
import { assertLocalDb } from './lib/assert-local-db';

// FP-263: pure script, no database; refuses only if a hosted URL is set in the environment.
assertLocalDb(undefined, { allowUnset: true });

let failed = 0;
function check(name: string, ok: boolean) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failed++;
}

const count = (s: string, needle: string) => s.split(needle).length - 1;

console.log('=== ADMIN_FOOTER_LINKS');
check('exactly 3 entries', ADMIN_FOOTER_LINKS.length === 3);
const expected = [
  ['/privacy', 'Privacy Policy'],
  ['/terms', 'Terms of Service'],
  ['/support', 'Help & Support'],
];
expected.forEach(([href, label], i) => {
  check(`entry ${i + 1}: ${href} "${label}"`, ADMIN_FOOTER_LINKS[i]?.href === href && ADMIN_FOOTER_LINKS[i]?.label === label);
});

console.log('\n=== AdminFooter.tsx source');
const footer = readFileSync('src/components/admin/AdminFooter.tsx', 'utf8');
check('contains target="_blank"', footer.includes('target="_blank"'));
check('contains rel="noopener noreferrer"', footer.includes('rel="noopener noreferrer"'));
check('contains aria-label', footer.includes('aria-label="Legal and support links"'));
check("does not contain 'use client'", !/['"]use client['"]/.test(footer));
check('is a <footer> with a <nav>', footer.includes('<footer') && footer.includes('<nav'));
check('no separator characters between links', !footer.includes('|'));
check('default export AdminFooter', /export default function AdminFooter\b/.test(footer));

console.log('\n=== app/admin/(shell)/layout.tsx');
const layout = readFileSync('app/admin/(shell)/layout.tsx', 'utf8');
check("imports AdminFooter", layout.includes("import AdminFooter from '@/src/components/admin/AdminFooter';"));
check('exactly one <AdminFooter /> tag', count(layout, '<AdminFooter />') === 1);
const iSidebar = layout.indexOf('<AdminSidebar');
const iMainClose = layout.indexOf('</main>');
const iFooter = layout.indexOf('<AdminFooter />');
check('<AdminFooter /> is after <AdminSidebar', iSidebar >= 0 && iFooter > iSidebar);
check('<AdminFooter /> is after </main>', iMainClose >= 0 && iFooter > iMainClose);
const iRowClose = layout.indexOf('</div>', iMainClose);
check('<AdminFooter /> is after the closing </div> of the flex-1 row (a sibling of the row, not inside it)', iRowClose > iMainClose && iFooter > iRowClose);
check('<AdminFooter /> is the last child of the outer div', /<AdminFooter \/>\s*<\/div>\s*\);\s*\}\s*$/.test(layout));
check("redirect('/login') still present 2 times", count(layout, "redirect('/login')") === 2);
check("redirect('/accept-terms') still present once", count(layout, "redirect('/accept-terms')") === 1);

console.log(failed === 0 ? '\nALL PASSED' : `\n${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
