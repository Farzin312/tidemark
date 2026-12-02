'use client';

import { Eye, EyeOff } from 'lucide-react';
import { useEffect, useState, type CSSProperties, type InputHTMLAttributes, type ReactNode } from 'react';
import { api, type AuthStatusDto } from '../../lib/client/api';
import { arcLength, arcPath } from '../../lib/client/geometry';
import { ThemeToggle, Wordmark } from '../shell/ShellFrame';
import { EnvPill } from '../ui/kit';

/** Only same-origin app paths are accepted as a post-sign-in destination. */
export function safeNext(raw: string | null): string {
  if (!raw || raw.length > 2048 || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\') || /[\u0000-\u001F\u007F]/.test(raw)) {
    return '/';
  }
  try {
    const base = 'https://tidemark.invalid';
    const u = new URL(raw, base);
    if (u.origin !== base) return '/';
    const out = `${u.pathname}${u.search}${u.hash}`;
    if (!out.startsWith('/') || out.startsWith('//') || out === '/login' || out.startsWith('/login/') || out === '/setup' || out.startsWith('/setup/')) {
      return '/';
    }
    return out;
  } catch {
    return '/';
  }
}

export function readQuery(name: string): string | null {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get(name);
}

/**
 * The server-rendered status is authoritative for first paint. One client refresh follows so a transient
 * server-side read failure (which fails closed) doesn't strand a real option until the next reload.
 */
export function useAuthStatus(initial: AuthStatusDto): AuthStatusDto {
  const [status, setStatus] = useState(initial);
  useEffect(() => {
    const controller = new AbortController();
    api.auth
      .status(controller.signal)
      .then((fresh) => {
        if (fresh && typeof fresh === 'object') setStatus((prev) => ({ ...prev, ...fresh }));
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  return status;
}

const TAGLINE = 'Nutrition, strength, cardio, and body trends in one quiet workspace.';

/** The decorative dial speaks the app's own palette: terracotta energy, ink protein, one muted cobalt thread. */
const RINGS = [
  { r: 132, width: 9, pct: 0.74, color: 'var(--accent)', opacity: 1 },
  { r: 110, width: 5, pct: 0.86, color: 'var(--ink)', opacity: 1 },
  { r: 92, width: 3, pct: 0.52, color: 'var(--cobalt)', opacity: 0.55 },
] as const;

/** Split frame shared by /login and /setup: a serene brand canvas beside the form. */
export function AuthFrame({ children, env }: { children: ReactNode; env?: AuthStatusDto['env'] | null }) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
      {/* ── Brand canvas (desktop) */}
      <section className="relative hidden overflow-hidden border-r border-line/70 bg-surface/60 lg:flex lg:flex-col lg:justify-between lg:p-12 xl:p-14">
        <div className="relative z-10 flex items-center gap-2.5">
          <Wordmark />
          <EnvPill env={env} />
        </div>

        <div
          className="surface-luminous relative z-10 mx-auto grid aspect-square w-full max-w-[min(380px,44vh)] place-items-center"
          style={{ ['--glow-inset' as string]: '-22%' } as CSSProperties}
          aria-hidden
        >
          <svg viewBox="0 0 300 300" className="h-full w-full">
            {RINGS.map((ring, i) => {
              const len = arcLength(ring.r, 270);
              return (
                <g key={ring.r}>
                  <path d={arcPath(150, 150, ring.r, 225, 495)} fill="none" stroke="var(--line-strong)" strokeOpacity={0.45} strokeWidth={ring.width} strokeLinecap="round" />
                  <path
                    className="arc-draw"
                    d={arcPath(150, 150, ring.r, 225, 495)}
                    fill="none"
                    stroke={ring.color}
                    strokeOpacity={ring.opacity}
                    strokeWidth={ring.width}
                    strokeLinecap="round"
                    strokeDasharray={`${len} ${len}`}
                    strokeDashoffset={len * (1 - ring.pct)}
                    style={{ ['--len' as string]: len, animationDelay: `${120 + i * 140}ms` } as CSSProperties}
                  />
                </g>
              );
            })}
          </svg>
          <div className="absolute text-center">
            <p className="num kin text-[56px] leading-none text-ink xl:text-[64px]">1,840</p>
            <p className="mt-2 text-[12px] text-ink-3">
              <span className="num">kcal</span> · <span className="num">142 g</span> protein
            </p>
          </div>
        </div>

        <div className="relative z-10">
          <h1 className="display text-[50px] leading-[0.98] text-ink xl:text-[62px]">
            Train on
            <br />
            what&apos;s <span className="display-italic">true</span>.
          </h1>
          <p className="mt-4 max-w-[38ch] text-[15px] leading-relaxed text-ink-2">{TAGLINE}</p>
        </div>

        {/* The tidemark: one slow curve along the foot of the canvas */}
        <svg viewBox="0 0 600 160" preserveAspectRatio="none" className="pointer-events-none absolute inset-x-0 bottom-0 h-[38%] w-full" aria-hidden>
          <defs>
            <linearGradient id="auth-tide" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--accent)" stopOpacity="0.1" />
              <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d="M0 74 C 90 34, 170 108, 290 70 S 480 22, 600 58 V160 H0 Z" fill="url(#auth-tide)" />
          <path d="M0 74 C 90 34, 170 108, 290 70 S 480 22, 600 58" fill="none" stroke="var(--accent)" strokeOpacity="0.4" strokeWidth="1.25" vectorEffect="non-scaling-stroke" />
        </svg>
      </section>

      {/* ── Form side */}
      <section className="flex min-h-dvh flex-col pb-[calc(1.25rem+env(safe-area-inset-bottom))] pl-[max(1.25rem,env(safe-area-inset-left))] pr-[max(1.25rem,env(safe-area-inset-right))] pt-[calc(1.25rem+env(safe-area-inset-top))] sm:px-10 lg:px-16 lg:py-10">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 lg:invisible">
            <div className="flex items-center gap-2.5">
              <Wordmark />
              <EnvPill env={env} />
            </div>
            <p className="mt-1.5 text-[12.5px] leading-snug text-ink-3">Train on what&apos;s true.</p>
          </div>
          <ThemeToggle />
        </div>
        <div className="animate-enter mx-auto flex w-full max-w-[420px] flex-1 flex-col pb-6 pt-7 sm:justify-center sm:py-10">{children}</div>
      </section>
    </div>
  );
}

/** Password input with a show/hide toggle. */
export function PasswordInput(props: Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'className'>) {
  const [visible, setVisible] = useState(false);
  return (
    <span className="relative block">
      <input {...props} type={visible ? 'text' : 'password'} className="input !pr-12" />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? 'Hide password' : 'Show password'}
        aria-pressed={visible}
        className="absolute right-0 top-0 grid h-full w-11 place-items-center rounded-r-xl text-ink-3 transition-colors hover:text-ink"
      >
        {visible ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
      </button>
    </span>
  );
}

/** The quiet notice used for "server unreachable" and OAuth return errors. */
export function AuthNotice({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'err' }) {
  return (
    <p
      role="alert"
      className={`rounded-xl border px-3 py-2.5 text-[12.5px] leading-snug ${tone === 'err' ? 'border-err/40 bg-err/5 text-err' : 'border-line bg-surface/60 text-ink-2'}`}
    >
      {children}
    </p>
  );
}

/** The quiet `or` rule between a federated sign-in button and the form below it. */
export function OrDivider() {
  return (
    <div className="flex items-center gap-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-3" aria-hidden>
      <span className="h-px flex-1 bg-line" /> or <span className="h-px flex-1 bg-line" />
    </div>
  );
}

export function GoogleG() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden focusable="false">
      <path fill="#4285F4" d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18z" />
      <path fill="#FBBC05" d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332z" />
      <path fill="#EA4335" d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58z" />
    </svg>
  );
}
