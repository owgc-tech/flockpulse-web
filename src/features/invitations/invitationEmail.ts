// FP-293: once an invitation is accepted the person is a member, and member emails are not
// shown anywhere. FP-318 extends this to revoked invitations, including the
// deleted-<member id>@deleted.invalid placeholder that member removal writes. The
// Invitations page is the only place an email appears, and only for PENDING invitations
// (an Admin must be able to see who is invited and revoke it).
// The type stays string: every non-pending row carries ''.
export function keepInvitationEmailOnlyWhenPending<T extends { status: string; email: string }>(rows: T[]): T[] {
  return rows.map(r => (r.status === 'PENDING' ? r : { ...r, email: '' }));
}
