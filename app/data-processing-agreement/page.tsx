import type { Metadata } from 'next';
import LegalPage from '@/src/features/legal-pages/LegalPage';

// FP-282: public, static, no login and no API call. The text is a placeholder until the content swap.
export const dynamic = 'force-static';

export const metadata: Metadata = { title: 'Data Processing Agreement | FlockPulse' };

export default function Page() {
  return <LegalPage doc="data-processing-agreement" />;
}
