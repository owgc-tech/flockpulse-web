import type { Metadata } from 'next';
import LegalPage from '@/src/features/legal-pages/LegalPage';

// FP-282 (addendum): public, static, no login and no API call. The text is a placeholder until the content swap.
export const dynamic = 'force-static';

export const metadata: Metadata = { title: 'Sub-processors | FlockPulse' };

export default function Page() {
  return <LegalPage doc="sub-processors" />;
}
