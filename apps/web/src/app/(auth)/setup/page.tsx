'use client';

import { Check, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../../../lib/client/api';
import { AuthFrame, readQuery } from '../../../components/auth/AuthFrame';
import { cx, Field, InlineError, Segmented } from '../../../components/ui/kit';

type Mode = 'create' | 'invite';
const MIN_PASSWORD = 12;

export default function SetupPage() {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>('create');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    const fromLink = readQuery('token') ?? readQuery('invite');
    if (fromLink) {
      setToken(fromLink);
      setMode('invite');
    }
    const mail = readQuery('email');
    if (mail) setEmail(mail);
  }, []);

  const longEnough = password.length >= MIN_PASSWORD;
  const ready = email.trim() !== '' && longEnough && (mode === 'create' || token.trim() !== '');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      await api.auth.register({
        email: email.trim(),
        password,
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

  const unavailable = error instanceof ApiError && error.unavailable;

  return (
    <AuthFrame kicker={mode === 'invite' ? 'Invite setup' : 'Create account'}>
      <p className="eyebrow">Set up</p>
      <h2 className="display mt-2 text-[40px] leading-[1.02] text-ink">
        Make it <span className="display-italic">yours</span>.
      </h2>
      <p className="mt-3 text-[14px] leading-relaxed text-ink-2">
        The first account on a fresh instance becomes its owner. After that, new accounts need an invite or the instance&apos;s setup token.
      </p>

      <Segmented
        className="mt-6"
        label="Setup path"
        value={mode}
        onChange={setMode}
        options={[
          { value: 'create', label: 'Create Account' },
          { value: 'invite', label: 'Invite Setup' },
        ]}
      />

      <form onSubmit={(e) => void submit(e)} className="mt-5 space-y-4" noValidate>
        <Field label="Display name" hint="Optional — how Today greets you.">
          <input className="input" name="name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Alex" />
        </Field>
        <Field label="Email">
          <input className="input" type="email" name="email" autoComplete="username" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
        </Field>
        <Field
          label="Password"
          hint={
            <span className={cx('inline-flex items-center gap-1.5', longEnough && 'text-ok')}>
              {longEnough ? <Check size={12} strokeWidth={3} /> : null}
              <span className="num">{password.length}</span> / <span className="num">{MIN_PASSWORD}</span> characters minimum — a long passphrase beats symbols
            </span>
          }
        >
          <input className="input" type="password" name="new-password" autoComplete="new-password" required minLength={MIN_PASSWORD} value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Field
          label={mode === 'invite' ? 'Invite or setup token' : 'Setup token (if this instance asks for one)'}
          hint={mode === 'invite' ? 'From your invite link, or from whoever runs this instance.' : 'Leave empty on a brand-new instance.'}
        >
          <input className="input num" name="setup-token" autoComplete="one-time-code" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} placeholder="paste token" />
        </Field>

        {error ? (
          unavailable ? (
            <p role="alert" className="rounded-xl border border-dashed border-line-strong px-3 py-2.5 text-[12.5px] leading-snug text-ink-2">
              This instance&apos;s registration endpoint isn&apos;t answering <span className="num">[{(error as ApiError).code}]</span>. No account was created.
            </p>
          ) : (
            <InlineError error={error} />
          )
        ) : null}

        <button type="submit" className="btn btn-primary btn-lg w-full" disabled={busy || !ready}>
          {busy ? <Loader2 size={16} className="animate-spin" /> : null}
          {mode === 'invite' ? 'Accept invite & continue' : 'Create account'}
        </button>
      </form>

      <p className="mt-7 text-[13.5px] text-ink-2">
        Already set up?{' '}
        <Link href="/login" className="font-semibold text-ink underline decoration-dotted underline-offset-4">
          Sign in
        </Link>{' '}
        — or try the demo athlete from there.
      </p>
    </AuthFrame>
  );
}
