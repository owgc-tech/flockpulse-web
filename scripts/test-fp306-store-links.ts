/**
 * FP-306: the App Store and Google Play links on the registration-complete screen.
 * Pure helper cases only: no network, no database (assertLocalDb with allowUnset, as the other pure scripts do).
 * NOT covered: the rendered screen, and whether the store pages actually open (phone only).
 */
import { showContinueToLogin, STORE_LINKS } from '../src/features/registration/registration-complete';
import { assertLocalDb } from './lib/assert-local-db';

// FP-263: pure script, no database; refuses only if a hosted URL is set in the environment.
assertLocalDb(undefined, { allowUnset: true });

let failed = 0;
function check(name: string, ok: boolean) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failed++;
}

const ios = STORE_LINKS.filter((l) => l.platform === 'ios');
const android = STORE_LINKS.filter((l) => l.platform === 'android');
check('exactly two entries', STORE_LINKS.length === 2);
check('exactly one ios entry', ios.length === 1);
check('exactly one android entry', android.length === 1);

for (const link of STORE_LINKS) {
  check(`${link.platform}: https`, new URL(link.url).protocol === 'https:');
  check(`${link.platform}: label is not empty`, link.label.trim().length > 0);
}

check('ios: host is apps.apple.com', new URL(ios[0].url).host === 'apps.apple.com');
check('ios: ends in the numeric id', /\/id6799501376$/.test(ios[0].url));
check('android: host is play.google.com', new URL(android[0].url).host === 'play.google.com');
check(
  'android: id=com.jwpunzalan.flockpulsemobile',
  new URL(android[0].url).searchParams.get('id') === 'com.jwpunzalan.flockpulsemobile',
);

// The login button rule is unchanged.
check('ADMIN -> true', showContinueToLogin('ADMIN') === true);
check('LEADER -> true', showContinueToLogin('LEADER') === true);
check('MEMBER -> false', showContinueToLogin('MEMBER') === false);
check('null -> false', showContinueToLogin(null) === false);

console.log(failed === 0 ? '\nALL PASSED' : `\n${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
