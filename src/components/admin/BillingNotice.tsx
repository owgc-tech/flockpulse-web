// FP-282: full-width strip under the community banner while the community is read-only or not active.
// Server component, no hooks. Renders nothing when there is no notice.

import type { BillingNoticeContent } from '@/src/features/billing/billing-notice';
import { SUPPORT_EMAIL } from '@/src/features/public-site/plans';

export default function BillingNotice({ notice }: { notice: BillingNoticeContent | null }) {
  if (!notice) return null;

  // With showEmail the text carries the support address once: make it a mailto link.
  const parts = notice.showEmail ? notice.text.split(SUPPORT_EMAIL) : [notice.text];

  return (
    <div
      role="status"
      className="shrink-0 border-b border-amber-300 bg-amber-100 px-6 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100"
    >
      {parts.length === 2 ? (
        <>
          {parts[0]}
          <a href={`mailto:${SUPPORT_EMAIL}`} className="font-medium underline hover:no-underline">
            {SUPPORT_EMAIL}
          </a>
          {parts[1]}
        </>
      ) : (
        notice.text
      )}
    </div>
  );
}
