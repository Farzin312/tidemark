'use client';

import { ArrowRight, Loader2, Zap } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../../../lib/client/api';
import { AuthFrame, readQuery, safeNext } from '../../../components/auth/AuthFrame';
import { Field, InlineError } from '../../../components/ui/kit';

export default function LoginPage() {
  const router = useRouter();
  const [next, setNext] = useState('/');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<'demo' | 'login' | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    setNext(safeNext(readQuery('next')));
    // Already signed in? Go straight through.
    api.auth
      .me(true)
      .then(() => router.replace(safeNext(readQuery('next'))))
      .catch(() => undefined);
  }, [router]);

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
    if (!email.trim() || !password) return;
    setBusy('login');
    setError(null);
    try {
      await api.auth.login(email.trim(), password);
      finish();
    } catch (cause) {
      setError(cause);
      setBusy(null);
    }
  };

  const unavailable = error instanceof ApiError && error.unavailable;

  return (
    <AuthFrame kicker="Sign in">
      <p className="eyebrow">Welcome back</p>
      <h2 className="display mt-2 text-[40px] leading-[1.02] text-ink">
        Pick up where you <span className="display-italic text-accent-ink">left off</span>.
      </h2>

      {/* Hero: one-click demo */}
      <button
        type="button"
        onClick={() => void demo()}
        disabled={busy !== null}
        className="group mt-8 flex w-full items-center gap-4 rounded-[22px] bg-accent px-5 py-4 text-left text-on-accent transition-transform duration-200 ease-spring hover:-translate-y-0.5 active:translate-y-0 disabled:opacity-70"
        style={{ boxShadow: 'var(--shadow-pill)' }}
      >
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-on-accent/15">
          {busy === 'demo' ? <Loader2 size={20} className="animate-spin" /> : <Zap size={20} strokeWidth={2.2} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[17px] font-bold leading-tight">Explore Demo Athlete</span>
          <span className="num mt-0.5 block text-[12.5px] opacity-85">demo@cadence.local · one click, seeded data</span>
        </span>
        <ArrowRight size={19} className="shrink-0 transition-transform group-hover:translate-x-1" />
      </button>

      <div className="my-7 flex items-center gap-3 text-[11px] font-bold uppercase tracking-[0.16em] text-ink-3">
        <span className="h-px flex-1 bg-line" /> or your account <span className="h-px flex-1 bg-line" />
      </div>

      <form onSubmit={(e) => void submit(e)} className="space-y-4" noValidate>
        <Field label="Email">
          <input className="input" type="email" name="email" autoComplete="username" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
        </Field>
        <Field label="Password">
          <input className="input" type="password" name="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        {error ? (
          unavailable ? (
            <p role="alert" className="rounded-xl border border-dashed border-line-strong px-3 py-2.5 text-[12.5px] leading-snug text-ink-2">
              This instance&apos;s sign-in endpoint isn&apos;t answering <span className="num">[{(error as ApiError).code}]</span>. Nothing was sent anywhere else — check that the server is running, then try again.
            </p>
          ) : (
            <InlineError error={error} />
          )
        ) : null}
        <button type="submit" className="btn btn-ink btn-lg w-full" disabled={busy !== null || !email.trim() || !password}>
          {busy === 'login' ? <Loader2 size={16} className="animate-spin" /> : null} Sign in
        </button>
      </form>

      <p className="mt-7 text-[13.5px] text-ink-2">
        New here, or holding an invite?{' '}
        <Link href="/setup" className="font-semibold text-ink underline decoration-dotted underline-offset-4">
          Create an account
        </Link>
      </p>
    </AuthFrame>
  );
}
