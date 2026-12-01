'use client';

import { ArrowRight, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { AuthFrame, AuthNotice, PasswordInput, safeNext, useAuthStatus } from '../../../components/auth/AuthFrame';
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
      <h2 className="display text-[28px] text-ink sm:text-[32px]">Sign in</h2>

      <div className="mt-6 space-y-4">
        {oauthMessage && !error ? <AuthNotice tone="err">{oauthMessage}</AuthNotice> : null}

        {status.google_auth_enabled ? (
          <>
            <a href={`/api/v1/auth/google?next=${encodeURIComponent(next)}`} className="btn btn-lg w-full bg-elevated">
              <GoogleG /> Continue with Google
            </a>
            <div className="flex items-center gap-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-3" aria-hidden>
              <span className="h-px flex-1 bg-line" /> or <span className="h-px flex-1 bg-line" />
            </div>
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
              placeholder="farzin312 or you@example.com"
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
          <button type="submit" className="btn btn-ink btn-lg w-full" disabled={busy !== null || !identifier.trim() || !password}>
            {busy === 'login' ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null} Sign in
          </button>
        </form>

        {status.demo_login_enabled ? (
          <button
            type="button"
            onClick={() => void demo()}
            disabled={busy !== null}
            className="tactile group flex w-full items-center gap-3 rounded-2xl border border-line bg-surface/60 px-4 py-3 text-left disabled:opacity-60"
          >
            <span className="min-w-0 flex-1">
              <span className="block text-[14px] font-semibold text-ink">Explore Demo Athlete</span>
              <span className="mt-0.5 block text-[12.5px] text-ink-3">One-click preview with sample data</span>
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
        <p className="mt-6 text-[13.5px]">
          <Link href="/setup" className="font-semibold text-ink underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-ink">
            {setupLink}
          </Link>
        </p>
      ) : null}
    </AuthFrame>
  );
}

function GoogleG() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden focusable="false">
      <path fill="#4285F4" d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18z" />
      <path fill="#FBBC05" d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332z" />
      <path fill="#EA4335" d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58z" />
    </svg>
  );
}
