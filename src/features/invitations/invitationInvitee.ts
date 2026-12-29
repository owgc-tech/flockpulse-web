// FP-318: pure and client-safe (no imports). What the Invitations page shows in its
// "Invitee" column for one row:
// - PENDING: the invited email.
// - ACCEPTED, member still active: the member's name, linked to their edit page only when
//   the viewer may open it (Admin tier).
// - ACCEPTED, member since removed (or no active member matches): "Removed member".
// - REVOKED, or any status this code does not know: "Not joined".
// Never returns an email for a non-pending row, even if one is passed in (for example a
// row an Admin just revoked in the browser, whose email is still in client state).
export interface InvitationInviteeInput {
  status: string;
  email: string;
  member: { id: string; name: string } | null;
}

export interface InvitationInvitee {
  text: string;
  href: string | null;
  muted: boolean;
}

export function invitationInvitee(row: InvitationInviteeInput, canLinkProfile: boolean): InvitationInvitee {
  if (row.status === 'PENDING') {
    return { text: row.email, href: null, muted: false };
  }
  if (row.status === 'ACCEPTED') {
    if (row.member) {
      return {
        text: row.member.name,
        href: canLinkProfile ? `/admin/members/${row.member.id}/edit` : null,
        muted: false,
      };
    }
    return { text: 'Removed member', href: null, muted: true };
  }
  return { text: 'Not joined', href: null, muted: true };
}
