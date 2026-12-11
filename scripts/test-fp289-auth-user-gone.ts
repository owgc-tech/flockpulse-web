/**
 * FP-289: pure tests, no network, no database (assertLocalDb with allowUnset).
 * Run: npx tsx scripts/test-fp289-auth-user-gone.ts
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { isAuthUserNotFound } from '../src/lib/auth/authUserNotFound';
import { assertLocalDb } from './lib/assert-local-db';

assertLocalDb(undefined, { allowUnset: true });

let failed = 0;
let total = 0;
function check(name: string, ok: boolean, detail = '') {
  total++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? ` -- ${detail}` : ''}`);
  if (!ok) failed++;
}

// ---- isAuthUserNotFound: login already gone → true ----
const gone: Array<[string, { status?: number; code?: string }]> = [
  ['404 + user_not_found', { status: 404, code: 'user_not_found' }],
  ['user_not_found, no status', { code: 'user_not_found' }],
  ['bare 404, no code', { status: 404 }],
];
for (const [name, e] of gone) check(`gone: ${name}`, isAuthUserNotFound(e) === true);

// ---- isAuthUserNotFound: any other error → false (revoke must stop) ----
const other: Array<[string, { status?: number; code?: string } | null | undefined]> = [
  ['null', null],
  ['undefined', undefined],
  ['500, no code', { status: 500 }],
  ['401 not_admin', { status: 401, code: 'not_admin' }],
  ['404 with another code', { status: 404, code: 'something_else' }],
  ['status 0 (network)', { status: 0 }],
  ['unexpected_failure, no status', { code: 'unexpected_failure' }],
  ['empty object', {}],
];
for (const [name, e] of other) check(`not gone: ${name}`, isAuthUserNotFound(e) === false);

// ---- static checks on revokeInvitation() ----
const src = readFileSync(join(__dirname, '..', 'src/features/invitations/invitation.service.ts'), 'utf8');
const start = src.indexOf('export async function revokeInvitation(');
check('revokeInvitation() found', start >= 0);
const body = src.slice(start);
const iDelete = body.indexOf('deleteUser(invitation.auth_user_id)');
const iHelper = body.indexOf('isAuthUserNotFound(deleteError)');
const iThrow = body.indexOf("'DELETE_USER_FAILED'");
const iRpc = body.indexOf("rpc('revoke_invitation'");
check('uses isAuthUserNotFound(deleteError)', iHelper > iDelete && iDelete >= 0);
check('still throws DELETE_USER_FAILED for other errors', iThrow > iHelper && iThrow < iRpc);
check('deleteUser still runs before revoke_invitation', iDelete >= 0 && iRpc > iDelete);
check('revoke_invitation called exactly once', (body.match(/rpc\('revoke_invitation'/g) ?? []).length === 1);

console.log(`\n${total - failed}/${total} passed`);
if (failed > 0) process.exit(1);
