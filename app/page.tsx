import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createSupabaseServerClient } from '@/src/lib/supabase/server';
import PublicHeader from '@/src/components/public/PublicHeader';
import PublicFooter from '@/src/components/public/PublicFooter';
import { TRIAL_NOTICE } from '@/src/features/public-site/plans';

// FP-282: public home page. A signed-in user (with a community) goes to the admin, exactly as before:
// accept-terms and the legal pages rely on "/" forwarding them. This page reads cookies, so it is dynamic.
export const metadata: Metadata = {
  title: 'FlockPulse',
  description: 'Plan events, collect RSVPs, record attendance and follow member progress for your community.',
};

const primaryButton =
  'rounded-full bg-zinc-900 px-6 py-3 text-sm font-medium text-white transition-colors hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300';
const secondaryButton =
  'rounded-full border border-zinc-300 px-6 py-3 text-sm font-medium text-zinc-900 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-100 dark:hover:bg-zinc-900';

export default async function Home() {
  let signedInWithCommunity = false;
  try {
    const supabase = await createSupabaseServerClient();
    const { data: { user } } = await supabase.auth.getUser();
    signedInWithCommunity = Boolean(user?.app_metadata?.tenant_id);
  } catch {
    // If the session cannot be read, show the public page (the same as signed out).
  }
  if (signedInWithCommunity) redirect('/admin/community');

  return (
    <div className="flex min-h-screen flex-col bg-white dark:bg-black">
      <PublicHeader />
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-16 text-center">
        <h1 className="text-4xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
          Events, attendance and member progress for your community
        </h1>
        <p className="mx-auto mt-6 max-w-xl text-lg leading-8 text-zinc-700 dark:text-zinc-300">
          Plan events, collect RSVPs, record attendance and follow member progress for your community.
        </p>
        <div className="mt-10 flex flex-wrap items-center justify-center gap-4">
          <Link href="/register/founder" className={primaryButton}>
            Start your community, free for 30 days
          </Link>
          <Link href="/pricing" className={secondaryButton}>
            See pricing
          </Link>
          <Link href="/login" className={secondaryButton}>
            Log in
          </Link>
        </div>
        <p className="mx-auto mt-8 max-w-xl text-sm text-zinc-600 dark:text-zinc-400">{TRIAL_NOTICE}</p>
      </main>
      <PublicFooter />
    </div>
  );
}
