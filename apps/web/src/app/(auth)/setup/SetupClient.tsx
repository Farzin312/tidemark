'use client';

import { Check, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { AuthFrame, AuthNotice, PasswordInput, useAuthStatus } from '../../../components/auth/AuthFrame';
import { cx, Field, InlineError, Segmented } from '../../../components/ui/kit';
import { api, ApiError, type AuthStatusDto } from '../../../lib/client/api';

type Mode = 'create' | 'invite';
const MIN_PASSWORD = 12;
const USERNAME = /^[a-z0-9][a-z0-9._-]{2,31}$/;

export function SetupClient({ initialStatus, token: linkToken, email: linkEmail }: { initialStatus: AuthStatusDto; token: string | null; email: string | null }) {
  const router = useRouter();
  const status = useAuthStatus(initialStatus);
  // An invite link, or an instance that already has its owner, means this is an invite redemption.
  const defaultMode: Mode = linkToken || (status.has_owner && status.mode === 'multi_user') ? 'invite' : 'create';
  const [picked, setPicked] = useState<Mode | null>(null);
  const mode = picked ?? defaultMode;

  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState(linkEmail ?? '');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState(linkToken ?? '');
  const [showToken, setShowToken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const handle = username.trim().toLowerCase();
  const handleOk = handle === '' || USERNAME.test(handle);
  const longEnough = password.length >= MIN_PASSWORD;
  const tokenRequired = mode === 'invite' || status.setup_token_required;
  const tokenVisible = tokenRequired || showToken || token !== '';
  const ready = email.trim() !== '' && longEnough && handleOk && (!tokenRequired || token.trim() !== '');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      await api.auth.register({
        email: email.trim(),
        password,
        ...(handle ? { username: handle } : {}),
        ...(name.trim() ? { display_name: name.trim() } : {}),
        ...(token.trim() ? (mode === 'invite' ? { invite_token: token.trim() } : { setup_token: token.trim() }) : {}),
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
  const signIn = (
    <p className="mt-6 text-[13.5px] text-ink-2">
      Already have an account?{' '}
      <Link href="/login" className="font-semibold text-ink underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-ink">
        Sign in
      </Link>
    </p>
  );

  if (status.registration_mode === 'closed' && !linkToken) {
    return (
      <AuthFrame env={status.env}>
        <h2 className="display text-[28px] text-ink sm:text-[32px]">Registration closed</h2>
        <p className="mt-2 text-[14px] text-ink-3">This server isn&apos;t accepting new accounts.</p>
        <Link href="/login" className="btn btn-ink btn-lg mt-6 w-full">
          Sign in
        </Link>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame env={status.env}>
      <h2 className="display text-[28px] text-ink sm:text-[32px]">{mode === 'invite' ? 'Join with an invite' : 'Create your account'}</h2>
      <p className="mt-2 text-[14px] text-ink-3">{mode === 'invite' ? 'Enter your invite token to join.' : 'First account becomes owner.'}</p>

      <Segmented
        className="mt-5"
        label="Setup path"
        value={mode}
        onChange={setPicked}
        options={[
          { value: 'create', label: 'Create Account' },
          { value: 'invite', label: 'Invite Setup' },
        ]}
      />

      <form onSubmit={(e) => void submit(e)} className="mt-5 space-y-4" noValidate>
        <Field label="Email">
          <input className="input" type="email" name="email" autoComplete="email" inputMode="email" autoCapitalize="none" spellCheck={false} required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Username" hint={handleOk ? 'Optional' : <span className="text-err">3–32: letters, digits, . _ -</span>}>
            <input className="input" name="username" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={32} value={username} onChange={(e) => setUsername(e.target.value)} placeholder="farzin312" aria-invalid={!handleOk} />
          </Field>
          <Field label="Display name" hint="Optional">
            <input className="input" name="name" autoComplete="name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Alex" />
          </Field>
        </div>
        <Field
          label="Password"
          hint={
            <span className={cx('inline-flex items-center gap-1.5', longEnough && 'text-ok')}>
              {longEnough ? <Check size={12} strokeWidth={3} aria-hidden /> : null}
              <span>
                <span className="num">{password.length}</span> / <span className="num">{MIN_PASSWORD}</span> characters
              </span>
            </span>
          }
        >
          <PasswordInput name="new-password" autoComplete="new-password" required minLength={MIN_PASSWORD} value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>

        {tokenVisible ? (
          <Field label={mode === 'invite' ? 'Invite token' : 'Setup token'}>
            <input className="input num" name="setup-token" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} required={tokenRequired} value={token} onChange={(e) => setToken(e.target.value)} placeholder="Paste token" />
          </Field>
        ) : (
          <button type="button" onClick={() => setShowToken(true)} className="text-[12.5px] font-medium text-ink-3 underline decoration-line-strong underline-offset-4 transition-colors hover:text-ink">
            Have a setup token?
          </button>
        )}

        {error ? (
          unreachable ? (
            <AuthNotice>
              Sign-up server unreachable <span className="num">[{unreachable.code}]</span>. Check that the server is running.
            </AuthNotice>
          ) : (
            <InlineError error={error} />
          )
        ) : null}

        <button type="submit" className="btn btn-primary btn-lg w-full" disabled={busy || !ready}>
          {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null}
          {mode === 'invite' ? 'Join' : 'Create account'}
        </button>
      </form>

      {signIn}
    </AuthFrame>
  );
}
