// FP-289: true when a Supabase Auth Admin API error means the login is already gone.
// The error code is the reliable signal; a bare 404 counts only when no code was sent.
export function isAuthUserNotFound(
  error: { status?: number; code?: string } | null | undefined
): boolean {
  if (!error) return false;
  if (error.code) return error.code === 'user_not_found';
  return error.status === 404;
}
