// FP-331: pure and client-safe (no server imports). The labelled lines one invitation card shows under its
// invitee and status. The fallbacks and the date formatting are EXACTLY the table's: '—' for no group,
// '—' for not responded, and new Date(x).toLocaleDateString() for the two dates. The invitee and the status
// badge are not here: the card uses invitationInvitee() and the status maps, same as the table.
export interface InvitationCardInput {
  role_display_name: string;
  group_name: string | null;
  inviter_name: string;
  invited_at: string;
  responded_at: string | null;
}

export interface InvitationCardLine {
  label: 'Role' | 'Group' | 'Invited by' | 'Invited' | 'Responded';
  value: string;
}

export function invitationCardLines(inv: InvitationCardInput): InvitationCardLine[] {
  return [
    { label: 'Role', value: inv.role_display_name },
    { label: 'Group', value: inv.group_name ?? '—' },
    { label: 'Invited by', value: inv.inviter_name },
    { label: 'Invited', value: new Date(inv.invited_at).toLocaleDateString() },
    { label: 'Responded', value: inv.responded_at ? new Date(inv.responded_at).toLocaleDateString() : '—' },
  ];
}
