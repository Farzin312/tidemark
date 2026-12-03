'use client';

import { ArrowRight, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { AuthCardHeader, AuthFrame, FormHint, GoogleG, OrDivider, PasswordInput, safeNext, useAuthStatus } from '../../../components/auth/AuthFrame';
import { TideAvatar } from '../../../components/mascot/TideMascot';
import { Field, InlineError, NoticeBanner } from '../../../components/ui/kit';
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
  const [attempted, setAttempted] = useState(false);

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

  const idMissing = !identifier.trim();
  const passwordMissing = !password;
  const showMissing = attempted && (idMissing || passwordMissing);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy !== null) return;
    if (idMissing || passwordMissing) {
      // The button stays live Cobalt; an empty submit points at the first blank field instead of doing nothing.
      setAttempted(true);
      const field = event.currentTarget.elements.namedItem(idMissing ? 'identifier' : 'password');
      if (field instanceof HTMLElement) field.focus();
      return;
    }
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
      <AuthCardHeader eyebrow="Account access" title="Sign in to Tidemark">
        Pick up your training, fuel and trends right where you left off.
      </AuthCardHeader>

      <div className="auth-rise auth-stagger-3 mt-6 space-y-4">
        {oauthMessage && !error ? <NoticeBanner tone="err">{oauthMessage}</NoticeBanner> : null}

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
              aria-invalid={attempted && idMissing ? true : undefined}
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              placeholder="Email or username"
            />
          </Field>
          <Field label="Password">
            <PasswordInput
              name="password"
              autoComplete="current-password"
              required
              aria-invalid={attempted && passwordMissing ? true : undefined}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
          {showMissing ? <FormHint>Enter your email or username and your password.</FormHint> : null}
          {error ? (
            unreachable ? (
              <NoticeBanner tone="err" title="Sign-in server unreachable">
                Check that the server is running. <span className="num">[{unreachable.code}]</span>
              </NoticeBanner>
            ) : (
              <InlineError error={error} />
            )
          ) : null}
          {/* Electric Cobalt at all times: never a washed-out disabled fill. It dims a touch only while signing in. */}
          <button
            type="submit"
            className="btn btn-primary btn-lg auth-cta w-full"
            aria-disabled={busy !== null ? true : undefined}
            aria-busy={busy === 'login' ? true : undefined}
          >
            {busy === 'login' ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null}
            {busy === 'login' ? 'Signing in' : 'Sign in'}
          </button>
        </form>

        {status.env !== 'production' && status.demo_login_enabled ? (
          <button
            type="button"
            onClick={() => void demo()}
            disabled={busy !== null}
            className="tactile group flex min-h-16 w-full items-center gap-3 rounded-2xl border border-line bg-surface px-3.5 py-3 text-left transition-colors hover:border-accent disabled:opacity-60"
          >
            <span aria-hidden className="grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-full border-2 border-accent bg-bg">
              <TideAvatar gender="boy" size={40} animated={false} className="shrink-0" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[14px] font-semibold text-ink">Explore Demo Athlete</span>
              <span className="mt-0.5 block text-[12.5px] text-ink-3">Try Tidemark with sample data</span>
            </span>
            <span aria-hidden className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent-soft text-accent-ink">
              {busy === 'demo' ? (
                <Loader2 size={17} className="animate-spin" />
              ) : (
                <ArrowRight size={17} className="motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out motion-safe:group-hover:translate-x-1" />
              )}
            </span>
          </button>
        ) : null}
      </div>

      {setupLink ? (
        <p className="auth-rise auth-stagger-4 mt-5 text-[13.5px]">
          <Link href="/setup" className="link-target font-semibold text-ink underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-ink">
            {setupLink}
          </Link>
        </p>
      ) : null}
    </AuthFrame>
  );
}
