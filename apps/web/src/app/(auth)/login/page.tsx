import type { Metadata } from 'next';
import { loadAuthStatus } from './auth-status';
import { LoginClient } from './LoginClient';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Sign in' };

function first(value: string | string[] | undefined): string | null {
  return (Array.isArray(value) ? value[0] : value) ?? null;
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [initialStatus, query] = await Promise.all([loadAuthStatus(), searchParams]);
  return <LoginClient initialStatus={initialStatus} next={first(query.next)} oauthError={first(query.oauth_error)} />;
}
