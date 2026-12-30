'use client';

import { useState, useTransition, useEffect } from 'react';
import type { InvitationDisplayRow, InvitationStatus } from '@/src/features/invitations/invitation.types';
import { invitationInvitee } from '@/src/features/invitations/invitationInvitee';
import { invitationCardLines } from '@/src/features/invitations/invitationCard';

interface Props {
  initialInvitations: InvitationDisplayRow[];
  token: string;
  tenantName?: string;
  // Admin tier. FP-338: Admin tier can revoke any pending invitation and open the invitee's
  // profile; a Leader can revoke only rows flagged invited_by_me, and gets no profile link.
  canManage: boolean;
}

const STATUS_LABELS: Record<InvitationStatus, string> = {
  PENDING: 'Pending',
  ACCEPTED: 'Accepted',
  REVOKED: 'Revoked',
};

const STATUS_CLASSES: Record<InvitationStatus, string> = {
  PENDING: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200',
  ACCEPTED: 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200',
  REVOKED: 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400',
};

export default function InvitationsTable({ initialInvitations, token, tenantName, canManage }: Props) {
  const [invitations, setInvitations] = useState<InvitationDisplayRow[]>(initialInvitations);

  // Keep the login screen's community name greeting up to date.
  // Written here (post-authentication) rather than before login so no
  // server round-trip happens before credentials are submitted.
  useEffect(() => {
    if (!tenantName) return;
    if (localStorage.getItem('fp_community_name') !== tenantName) {
      localStorage.setItem('fp_community_name', tenantName);
    }
  }, [tenantName]);
  const [filter, setFilter] = useState<InvitationStatus | 'ALL'>('ALL');
  const [revoking, setRevoking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const visible = filter === 'ALL' ? invitations : invitations.filter(i => i.status === filter);

  // FP-338: Revoke shows on a pending row the viewer may revoke (Admin tier: any; a Leader: their own).
  const canRevoke = (inv: InvitationDisplayRow) => inv.status === 'PENDING' && (canManage || inv.invited_by_me);
  const showActions = canManage || visible.some(i => i.invited_by_me);

  async function handleRevoke(id: string, email: string) {
    if (!confirm(`Revoke invitation for ${email}? The invitation link will be permanently deactivated.`)) return;
    setError(null);
    setRevoking(id);

    startTransition(async () => {
      try {
        const res = await fetch(`/api/invitations/${id}/revoke`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          setError(body?.error?.message ?? 'Failed to revoke invitation');
          setRevoking(null);
          return;
        }
        setInvitations(prev =>
          prev.map(inv => inv.id === id ? { ...inv, status: 'REVOKED' as InvitationStatus } : inv)
        );
      } catch {
        setError('Network error — please try again');
      } finally {
        setRevoking(null);
      }
    });
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Status filter */}
      <div className="flex flex-wrap gap-2">
        {(['ALL', 'PENDING', 'ACCEPTED', 'REVOKED'] as const).map(s => (
          <button
            key={s}
            onClick={() => setFilter(s)}
            className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
              filter === s
                ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                : 'border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400'
            }`}
          >
            {s === 'ALL' ? 'All' : STATUS_LABELS[s]}
          </button>
        ))}
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-300">
          {error}
        </div>
      )}

      {visible.length === 0 ? (
        <div className="rounded-xl border border-zinc-200 bg-white p-8 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400">
          No invitations{filter !== 'ALL' ? ` with status ${STATUS_LABELS[filter]}` : ''}.
        </div>
      ) : (
        <>
        {/* FP-331: below xl each invitation is a card with everything the table shows. */}
        <ul className="flex flex-col gap-3 xl:hidden">
          {visible.map(inv => {
            const invitee = invitationInvitee(inv, canManage);
            return (
              <li key={inv.id} className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
                <div className="flex items-start justify-between gap-3">
                  <div className={`min-w-0 break-words text-sm font-medium [overflow-wrap:anywhere] ${invitee.muted ? 'text-zinc-500 dark:text-zinc-400' : 'text-zinc-900 dark:text-zinc-100'}`}>
                    {invitee.href ? (
                      <a href={invitee.href} className="underline-offset-2 hover:underline">{invitee.text}</a>
                    ) : (
                      invitee.text
                    )}
                  </div>
                  <span className={`inline-block flex-shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_CLASSES[inv.status]}`}>
                    {STATUS_LABELS[inv.status]}
                  </span>
                </div>
                <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                  {invitationCardLines(inv).map(line => (
                    <div key={line.label} className="contents">
                      <dt className="text-zinc-500 dark:text-zinc-400">{line.label}</dt>
                      <dd className="min-w-0 break-words text-zinc-700 dark:text-zinc-300">{line.value}</dd>
                    </div>
                  ))}
                </dl>
                {canRevoke(inv) && (
                  <div className="mt-4 border-t border-zinc-100 pt-3 dark:border-zinc-800">
                    <button
                      onClick={() => handleRevoke(inv.id, inv.email)}
                      disabled={revoking === inv.id || isPending}
                      className="flex min-h-11 w-full items-center justify-center rounded-lg border border-red-200 px-3 text-sm font-medium text-red-600 hover:bg-red-50 disabled:opacity-50 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950"
                    >
                      {revoking === inv.id ? 'Revoking…' : 'Revoke'}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>

        {/* xl and up: the table, in a box that scrolls sideways instead of cutting off. */}
        <div className="hidden overflow-x-auto rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950 xl:block">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-zinc-100 dark:border-zinc-800">
                <th className="px-4 py-3 text-left font-medium text-zinc-500 dark:text-zinc-400">Invitee</th>
                <th className="px-4 py-3 text-left font-medium text-zinc-500 dark:text-zinc-400">Role</th>
                <th className="px-4 py-3 text-left font-medium text-zinc-500 dark:text-zinc-400">Group</th>
                <th className="px-4 py-3 text-left font-medium text-zinc-500 dark:text-zinc-400">Status</th>
                <th className="px-4 py-3 text-left font-medium text-zinc-500 dark:text-zinc-400">Invited by</th>
                <th className="px-4 py-3 text-left font-medium text-zinc-500 dark:text-zinc-400">Invited</th>
                <th className="px-4 py-3 text-left font-medium text-zinc-500 dark:text-zinc-400">Responded</th>
                {showActions && <th className="px-4 py-3"></th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {visible.map(inv => {
                // FP-318: the name for an accepted row, the email only while pending.
                const invitee = invitationInvitee(inv, canManage);
                return (
                  <tr key={inv.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-900">
                    <td className={`px-4 py-3 ${invitee.muted ? 'text-zinc-500 dark:text-zinc-400' : 'text-zinc-900 dark:text-zinc-100'}`}>
                      {invitee.href ? (
                        <a href={invitee.href} className="underline-offset-2 hover:underline">{invitee.text}</a>
                      ) : (
                        invitee.text
                      )}
                    </td>
                    <td className="px-4 py-3 text-zinc-700 dark:text-zinc-300">{inv.role_display_name}</td>
                    <td className="px-4 py-3 text-zinc-500 dark:text-zinc-400">{inv.group_name ?? '—'}</td>
                    <td className="px-4 py-3">
                      <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_CLASSES[inv.status]}`}>
                        {STATUS_LABELS[inv.status]}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-zinc-500 dark:text-zinc-400">{inv.inviter_name}</td>
                    <td className="px-4 py-3 text-zinc-500 dark:text-zinc-400">
                      {new Date(inv.invited_at).toLocaleDateString()}
                    </td>
                    <td className="px-4 py-3 text-zinc-500 dark:text-zinc-400">
                      {inv.responded_at ? new Date(inv.responded_at).toLocaleDateString() : '—'}
                    </td>
                    {showActions && (
                      <td className="whitespace-nowrap px-4 py-3">
                        {canRevoke(inv) && (
                          <button
                            onClick={() => handleRevoke(inv.id, inv.email)}
                            disabled={revoking === inv.id || isPending}
                            className="rounded px-2 py-1 text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:hover:bg-red-950"
                          >
                            {revoking === inv.id ? 'Revoking…' : 'Revoke'}
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        </>
      )}
    </div>
  );
}
