// FP-293: once an invitation is accepted the person is a member, and member emails are not
// shown anywhere. The Invitations page is the only place an email appears, and only for
// invitations that are not accepted yet (an Admin must be able to resend or revoke).
// The type stays string: an accepted row carries ''.
export function blankAcceptedInvitationEmail<T extends { status: string; email: string }>(rows: T[]): T[] {
  return rows.map(r => (r.status === 'ACCEPTED' ? { ...r, email: '' } : r));
}
