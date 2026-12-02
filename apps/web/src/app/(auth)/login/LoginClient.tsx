'use client';

import { ArrowRight, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { AuthFrame, AuthNotice, GoogleG, OrDivider, PasswordInput, safeNext, useAuthStatus } from '../../../components/auth/AuthFrame';
import { TideAvatar } from '../../../components/mascot/TideMascot';
import { Field, InlineError } from '../../../components/ui/kit';
import { api, ApiError, type AuthStatusDto } from '../../../lib/client/api';

const OAUTH_ERRORS: Record<string, string> = {
  disabled: "Google sign-in isn't enabled on this server.",
  invalid_state: 'Google sign-in expired. Try again.',
  email_unverified: "That Google account's email isn't verified.",
  account_conflict: 'An account with this email already exists. Sign in with your password.',
  invite_required: 'No account for that Google address. Ask for an invite.',
  registration_closed: 'Registration is closed on this server.',
  account_disabled: 'This account is disabled.',
  rate_limited: 'Too many sign-in attempts. Try again shortly.',
  failed: 'Google sign-in failed. Try again.',
};

export function LoginClient({ initialStatus, next: rawNext, oauthError }: { initialStatus: AuthStatusDto; next: string | null; oauthError: string | null }) {
  const router = useRouter();
  const status = useAuthStatus(initialStatus);
  const next = safeNext(rawNext);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<'demo' | 'login' | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    // Already signed in? Go straight through.
    api.auth
      .me(true)
      .then(() => router.replace(next))
      .catch(() => undefined);
  }, [router, next]);

  const finish = () => {
    router.replace(next);
    router.refresh();
  };

  const demo = async () => {
    setBusy('demo');
    setError(null);
    try {
      await api.auth.demo();
      finish();
    } catch (cause) {
      setError(cause);
      setBusy(null);
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!identifier.trim() || !password) return;
    setBusy('login');
    setError(null);
    try {
      await api.auth.login(identifier.trim(), password);
      finish();
    } catch (cause) {
      setError(cause);
      setBusy(null);
    }
  };

  const unreachable = error instanceof ApiError && (error.unavailable || error.offline) ? error : null;
  const oauthMessage = oauthError ? (Object.hasOwn(OAUTH_ERRORS, oauthError) ? OAUTH_ERRORS[oauthError] : OAUTH_ERRORS.failed) : null;
  const setupLink =
    status.registration_mode === 'initial_owner'
      ? 'Create owner account'
      : status.registration_mode === 'invite_only'
        ? 'Have an invite? Set up account'
        : null;

  return (
    <AuthFrame env={status.env}>
      <div className="flex items-center gap-3">
        <div aria-hidden className="flex shrink-0 items-center">
          <TideAvatar gender="boy" stage="vanguard" size={36} className="z-10 -mr-1.5" />
          <TideAvatar gender="girl" stage="steady" kit="tangerine" size={36} />
        </div>
        <h2 className="display text-[28px] leading-none text-ink sm:text-[32px]">Sign in</h2>
      </div>

      <div className="mt-6 space-y-4">
        {oauthMessage && !error ? <AuthNotice tone="err">{oauthMessage}</AuthNotice> : null}

        {status.google_auth_enabled ? (
          <>
            <a href={`/api/v1/auth/google?next=${encodeURIComponent(next)}`} className="btn btn-lg w-full bg-elevated">
              <GoogleG /> Continue with Google
            </a>
            <OrDivider />
          </>
        ) : null}

        <form onSubmit={(e) => void submit(e)} className="space-y-4" noValidate>
          <Field label="Email or username">
            <input
              className="input"
              type="text"
              name="identifier"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              required
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              placeholder="Email or username"
            />
          </Field>
          <Field label="Password">
            <PasswordInput name="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          {error ? (
            unreachable ? (
              <AuthNotice>
                Sign-in server unreachable <span className="num">[{unreachable.code}]</span>. Check that the server is running.
              </AuthNotice>
            ) : (
              <InlineError error={error} />
            )
          ) : null}
          {/* Electric Cobalt: the one unmistakable action. Disabled (empty form) it reads as a flat surface. */}
          <button type="submit" className="btn btn-primary btn-lg w-full" disabled={busy !== null || !identifier.trim() || !password}>
            {busy === 'login' ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null} Sign in
          </button>
        </form>

        {status.env !== 'production' && status.demo_login_enabled ? (
          <button
            type="button"
            onClick={() => void demo()}
            disabled={busy !== null}
            className="tactile group flex min-h-14 w-full items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-left disabled:opacity-60"
          >
            <span className="min-w-0 flex-1">
              <span className="block text-[14px] font-semibold text-ink">Explore Demo Athlete</span>
              <span className="mt-0.5 block text-[12.5px] text-ink-3">Try Tidemark with sample data</span>
            </span>
            {busy === 'demo' ? (
              <Loader2 size={17} className="shrink-0 animate-spin text-ink-3" aria-hidden />
            ) : (
              <ArrowRight size={17} className="shrink-0 text-ink-3 transition-transform duration-200 ease-out group-hover:translate-x-0.5" aria-hidden />
            )}
          </button>
        ) : null}
      </div>

      {setupLink ? (
        <p className="mt-4 text-[13.5px]">
          <Link href="/setup" className="link-target font-semibold text-ink underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-ink">
            {setupLink}
          </Link>
        </p>
      ) : null}
    </AuthFrame>
  );
}
