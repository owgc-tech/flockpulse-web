// FP-313: the child process environment for `npm run dev:local`. Pure: no imports, no I/O.
//
// Next.js never replaces a variable that is already present in the process environment with a
// value from .env.local, and an empty string counts as present. So every name below is set to ''
// in the child process, and .env.local can no longer supply a real Mailtrap login or Geocodio key:
// a local run sends no real email and makes no paid address lookups. The app already handles the
// blanks: sendEmail() throws EMAIL_NOT_CONFIGURED (the invitation is still created, with a warning)
// and isResolvableAddress() skips the check.

// Keep in step with src/lib/email/mailer.ts and src/lib/geocodio.ts (scripts/test-fp263-local-guard.ts checks it).
export const BLANKED_VARS = Object.freeze([
  'MAILTRAP_HOST',
  'MAILTRAP_PORT',
  'MAILTRAP_USER',
  'MAILTRAP_PASS',
  'MAILTRAP_FROM_EMAIL',
  'GEOCODIO_API_KEY',
]);

/**
 * Returns a NEW environment object for the `next dev` child process: the base environment, the
 * local Supabase values, the local site URL, and every BLANKED_VARS name set to ''. The blanks are
 * applied last so nothing can put a value back. `baseEnv` is never changed.
 */
export function buildDevLocalEnv(baseEnv, { apiUrl, anonKey, serviceKey }) {
  const env = {
    ...baseEnv,
    NEXT_PUBLIC_SUPABASE_URL: apiUrl,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: anonKey,
    SUPABASE_SERVICE_ROLE_KEY: serviceKey,
    NEXT_PUBLIC_SITE_URL: 'http://localhost:3000',
  };
  for (const name of BLANKED_VARS) env[name] = '';
  return env;
}
