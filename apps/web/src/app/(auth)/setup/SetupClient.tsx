'use client';

import { Check, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { AuthCardHeader, AuthFrame, FormHint, GoogleG, OrDivider, PasswordInput, useAuthStatus } from '../../../components/auth/AuthFrame';
import { cx, Field, InlineError, NoticeBanner } from '../../../components/ui/kit';
import { api, ApiError, type AuthStatusDto } from '../../../lib/client/api';

type Mode = 'create' | 'invite';
const MIN_PASSWORD = 12;
const USERNAME = /^[a-z0-9][a-z0-9._-]{2,31}$/;

/**
 * Account setup. The instance decides the path, so there is no toggle to pick the wrong one:
 * `initial_owner` creates the owner, `invite_only` redeems an invite.
 */
export function SetupClient({ initialStatus, token: linkToken, email: linkEmail }: { initialStatus: AuthStatusDto; token: string | null; email: string | null }) {
  const router = useRouter();
  const status = useAuthStatus(initialStatus);

  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState(linkEmail ?? '');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState(linkToken ?? '');
  const [fromLink, setFromLink] = useState(Boolean(linkToken));
  const [editToken, setEditToken] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [attempted, setAttempted] = useState(false);

  // Invite links carry the token in the URL fragment (`/setup#invite=…&email=…`), which never reaches the
  // server or its logs. Older `?invite=` / `?token=` links still work. Either way the token is lifted into
  // state and the address bar is scrubbed at once, so it does not linger in history.
  useEffect(() => {
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const query = new URLSearchParams(window.location.search);
    const found = hash.get('invite') ?? hash.get('token') ?? query.get('invite') ?? query.get('token');
    const address = hash.get('email') ?? query.get('email');
    if (found) {
      setToken(found);
      setFromLink(true);
    }
    if (address) setEmail((prev) => prev || address);
    if (window.location.hash || window.location.search) window.history.replaceState(null, '', '/setup');
  }, []);

  // `closed` only reaches the form when a link supplied a token; that can only be an invite.
  const mode: Mode = status.registration_mode === 'initial_owner' ? 'create' : 'invite';
  const invite = mode === 'invite';

  const handle = username.trim().toLowerCase();
  const handleOk = handle === '' || USERNAME.test(handle);
  const longEnough = password.length >= MIN_PASSWORD;
  const cleanToken = token.trim();
  const tokenRequired = invite || status.setup_token_required;
  const ready = email.trim() !== '' && longEnough && handleOk && (!tokenRequired || cleanToken !== '');

  // The first thing still missing, with the field it lives in. The button stays live Cobalt, so an early
  // submit names the gap and moves focus to it instead of greying out.
  const gap: { field: string; message: string } | null =
    email.trim() === ''
      ? { field: 'email', message: 'Enter your email.' }
      : !handleOk
        ? { field: 'username', message: 'Usernames use 3 to 32 letters, digits, dots, underscores or hyphens.' }
        : !longEnough
          ? { field: 'new-password', message: `Use at least ${MIN_PASSWORD} characters for your password.` }
          : tokenRequired && cleanToken === ''
            ? { field: invite ? 'invite-token' : 'setup-token', message: invite ? 'Paste your invite token.' : 'Paste your setup token.' }
            : null;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    if (!ready) {
      setAttempted(true);
      if (gap) {
        // The invite token field sits above this form, so look it up on the document.
        const target = event.currentTarget.elements.namedItem(gap.field) ?? document.getElementsByName(gap.field)[0];
        if (target instanceof HTMLElement) target.focus();
      }
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.auth.register({
        email: email.trim(),
        password,
        ...(handle ? { username: handle } : {}),
        ...(name.trim() ? { display_name: name.trim() } : {}),
        ...(cleanToken ? (invite ? { invite_token: cleanToken } : { setup_token: cleanToken }) : {}),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      router.replace('/');
      router.refresh();
    } catch (cause) {
      setError(cause);
      setBusy(false);
    }
  };

  const unreachable = error instanceof ApiError && (error.unavailable || error.offline) ? error : null;

  if (status.registration_mode === 'closed' && cleanToken === '') {
    return (
      <AuthFrame env={status.env}>
        <AuthCardHeader eyebrow="Account access" title="Registration closed">
          This server isn&apos;t accepting new accounts.
        </AuthCardHeader>
        <Link href="/login" className="auth-rise auth-stagger-3 btn btn-primary btn-lg mt-6 w-full">
          Sign in
        </Link>
      </AuthFrame>
    );
  }

  const inviteApplied = invite && fromLink && cleanToken !== '' && !editToken;
  const quietLink = 'link-target text-[12.5px] font-medium text-ink-2 underline decoration-line-strong underline-offset-4 transition-colors hover:text-ink';

  return (
    <AuthFrame env={status.env}>
      <AuthCardHeader eyebrow="Get started" title={invite ? 'Join with an invite' : 'Create owner account'}>
        {invite ? (inviteApplied ? 'Your invite is applied. Choose how you sign in.' : 'Enter the invite token shared by your administrator.') : 'The first account owns this instance.'}
      </AuthCardHeader>

      {invite ? (
        <div className="auth-rise auth-stagger-3 mt-6 space-y-4">
          {inviteApplied ? (
            <p className="flex items-center justify-between gap-3 border-y border-line py-1.5 text-[13px] text-ink-2">
              <span className="inline-flex items-center gap-2 font-medium text-ink">
                <Check size={14} strokeWidth={2.6} className="text-accent" aria-hidden /> Invite applied
              </span>
              <button type="button" className={quietLink} onClick={() => setEditToken(true)}>
                Use a different token
              </button>
            </p>
          ) : (
            <Field label="Invite token">
              <input
                className="input num"
                name="invite-token"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                aria-invalid={attempted && cleanToken === '' ? true : undefined}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Paste token"
              />
            </Field>
          )}

          {/* A POST form, so the invite token travels in the request body and never in a URL. */}
          {status.google_auth_enabled && cleanToken !== '' ? (
            <>
              <form method="POST" action="/api/v1/auth/google">
                <input type="hidden" name="invite_token" value={cleanToken} />
                <input type="hidden" name="next" value="/" />
                <button type="submit" className="btn btn-lg w-full bg-elevated">
                  <GoogleG /> Continue with Google
                </button>
              </form>
              <OrDivider />
            </>
          ) : null}
        </div>
      ) : null}

      <form onSubmit={(e) => void submit(e)} className={cx('auth-rise space-y-4', invite ? 'auth-stagger-4 mt-4' : 'auth-stagger-3 mt-6')} noValidate>
        <Field label="Email">
          <input className="input" type="email" name="email" autoComplete="email" inputMode="email" autoCapitalize="none" spellCheck={false} required aria-invalid={attempted && email.trim() === '' ? true : undefined} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Username" hint={handleOk ? 'Optional' : <span className="text-err">3–32: letters, digits, . _ -</span>}>
            <input className="input" name="username" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={32} value={username} onChange={(e) => setUsername(e.target.value)} placeholder="username" aria-invalid={!handleOk} />
          </Field>
          <Field label="Display name" hint="Optional">
            <input className="input" name="name" autoComplete="name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" />
          </Field>
        </div>
        <Field
          label="Password"
          hint={
            <span className={cx('inline-flex items-center gap-1.5', longEnough && 'text-accent-ink')}>
              {longEnough ? <Check size={12} strokeWidth={3} aria-hidden /> : null}
              <span>
                <span className="num">{password.length}</span> / <span className="num">{MIN_PASSWORD}</span> characters
              </span>
            </span>
          }
        >
          <PasswordInput
            name="new-password"
            autoComplete="new-password"
            required
            minLength={MIN_PASSWORD}
            aria-invalid={attempted && !longEnough ? true : undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>

        {invite ? null : tokenRequired || showToken || token !== '' ? (
          <Field label="Setup token">
            <input
              className="input num"
              name="setup-token"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              required={tokenRequired}
              aria-invalid={attempted && tokenRequired && cleanToken === '' ? true : undefined}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Paste token"
            />
          </Field>
        ) : (
          <button type="button" onClick={() => setShowToken(true)} className={quietLink}>
            Have a setup token?
          </button>
        )}

        {attempted && gap ? <FormHint>{gap.message}</FormHint> : null}

        {error ? (
          unreachable ? (
            <NoticeBanner tone="err" title="Sign-up server unreachable">
              Check that the server is running. <span className="num">[{unreachable.code}]</span>
            </NoticeBanner>
          ) : (
            <InlineError error={error} />
          )
        ) : null}

        {/* Electric Cobalt at all times: it dims a touch only while the account is being created. */}
        <button type="submit" className="btn btn-primary btn-lg auth-cta w-full" aria-disabled={busy ? true : undefined} aria-busy={busy ? true : undefined}>
          {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null}
          {invite ? 'Join' : 'Create owner account'}
        </button>
      </form>

      <p className="auth-rise auth-stagger-4 mt-6 text-[13.5px] text-ink-2">
        Already have an account?{' '}
        <Link href="/login" className="font-semibold text-ink underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-ink">
          Sign in
        </Link>
      </p>
    </AuthFrame>
  );
}
