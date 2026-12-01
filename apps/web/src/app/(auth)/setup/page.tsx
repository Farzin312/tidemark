import type { Metadata } from 'next';
import { loadAuthStatus } from '../login/auth-status';
import { SetupClient } from './SetupClient';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Set up' };

function first(value: string | string[] | undefined): string | null {
  return (Array.isArray(value) ? value[0] : value) ?? null;
}

export default async function SetupPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [initialStatus, query] = await Promise.all([loadAuthStatus(), searchParams]);
  return <SetupClient initialStatus={initialStatus} token={first(query.token) ?? first(query.invite)} email={first(query.email)} />;
}
