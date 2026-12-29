// FP-301: PasswordInput (show/hide password button). Plain tsx, no new dependency, no database.
// Covered here: the server-rendered initial markup, and a source scan of app/ and src/.
// NOT auto-tested: the click toggle itself (hidden <-> visible, value kept). There is no DOM test framework in
// this repo, so that is a manual step for Joseph (see the PR description).
// Pure: calls assertLocalDb with allowUnset (FP-263, FP-316).
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import PasswordInput from '../src/components/PasswordInput';
import { assertLocalDb } from './lib/assert-local-db';

assertLocalDb(undefined, { allowUnset: true });

let failed = 0;
let ran = 0;
function check(name: string, ok: boolean, detail = '') {
  ran++;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? ` -- ${detail}` : ''}`);
}

const html = renderToStaticMarkup(
  createElement(PasswordInput, {
    id: 'pw', name: 'password', required: true, minLength: 8, autoComplete: 'new-password',
    value: 'abc123', onChange: () => {}, className: 'x-class',
  }),
);
const input = html.match(/<input\b[^>]*>/)?.[0] ?? '';
const button = html.match(/<button\b[^>]*>/)?.[0] ?? '';
const svg = html.match(/<svg\b[^>]*>/)?.[0] ?? '';

check('input starts as type="password"', input.includes('type="password"'), input);
check('input keeps id', input.includes('id="pw"'));
check('input keeps name', input.includes('name="password"'));
check('input keeps required', input.includes('required'));
check('input keeps minLength', input.includes('minLength="8"') || input.includes('minlength="8"'));
check('input keeps autoComplete', input.includes('autoComplete="new-password"') || input.includes('autocomplete="new-password"'));
check('input keeps value', input.includes('value="abc123"'));
check('input keeps className and adds w-full', input.includes('class="w-full x-class"'), input);
check('input has paddingRight 2.5rem inline', /padding-right:\s*2\.5rem/.test(input), input);
check('exactly one input and one button', (html.match(/<input\b/g) ?? []).length === 1 && (html.match(/<button\b/g) ?? []).length === 1);
check('button is type="button" (never submits)', button.includes('type="button"'), button);
check('button label is "Show password"', button.includes('aria-label="Show password"'));
check('button aria-pressed="false"', button.includes('aria-pressed="false"'));
check('button aria-controls points at the input id', button.includes('aria-controls="pw"'));
check('icon is aria-hidden and not focusable', svg.includes('aria-hidden="true"') && svg.includes('focusable="false"'), svg);
check('button comes right after the input', html.indexOf('<button') > html.indexOf('<input'));
check('the password value is not written to any data- attribute', !/data-[a-z-]+="[^"]*abc123/.test(html));

const noClass = renderToStaticMarkup(createElement(PasswordInput, { id: 'n' }));
check('no className given: input still has w-full', /<input\b[^>]*class="w-full"/.test(noClass), noClass);
const noId = renderToStaticMarkup(createElement(PasswordInput, { name: 'p' }));
check('no id given: no aria-controls', !/aria-controls/.test(noId));
const dis = renderToStaticMarkup(createElement(PasswordInput, { id: 'd', disabled: true }));
check('disabled input also disables the button', /<input\b[^>]*disabled/.test(dis) && /<button\b[^>]*disabled/.test(dis), dis);
const uncontrolled = renderToStaticMarkup(createElement(PasswordInput, { id: 'u', name: 'u', defaultValue: 'zzz' }));
check('works uncontrolled (defaultValue, no onChange)', uncontrolled.includes('value="zzz"'));

// source scan
function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}
const root = process.cwd();
const files = [...walk(path.join(root, 'app')), ...walk(path.join(root, 'src'))];
const component = path.join(root, 'src', 'components', 'PasswordInput.tsx');
const raw = files.filter((f) => f !== component && fs.readFileSync(f, 'utf8').includes('type="password"'));
check('no file under app/ or src/ has type="password" outside PasswordInput.tsx', raw.length === 0, raw.join(', '));
const users = files.filter((f) => f !== component).map((f) => ({ f, n: (fs.readFileSync(f, 'utf8').match(/<PasswordInput\b/g) ?? []).length })).filter((x) => x.n > 0);
check('exactly 9 <PasswordInput usages', users.reduce((a, x) => a + x.n, 0) === 9, JSON.stringify(users));
check('they are spread over exactly the 5 expected files', users.length === 5, users.map((x) => path.relative(root, x.f)).join(', '));

console.log(failed === 0 ? `\nALL PASSED (${ran} checks)` : `\n${failed} FAILED of ${ran}`);
process.exit(failed === 0 ? 0 : 1);
