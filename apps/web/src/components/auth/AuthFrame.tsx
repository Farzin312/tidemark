'use client';

import { Eye, EyeOff } from 'lucide-react';
import { useEffect, useState, type CSSProperties, type InputHTMLAttributes, type ReactNode } from 'react';
import { api, type AuthStatusDto } from '../../lib/client/api';
import { ThemeToggle, Wordmark } from '../shell/ShellFrame';
import { TideMascot } from '../mascot/TideMascot';
import { IconBarbell, IconFuelFlame, IconScaleWave, TidemarkMark } from '../ui/CadenceIcons';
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

const TAGLINE = 'Nutrition, strength, cardio and body trends in one fast, honest workspace.';

/**
 * Midnight Pop: the brand panel's own flat palette (Midnight Navy, Electric Cobalt, Vibrant Tangerine, Sunburst
 * Gold). Like Tide's fur and kit it is fixed, so the showcase reads the same on the light and the dark canvas.
 * Text pairs: --pop-ink on --pop is ≥ 17:1, --pop-ink-2 on --pop is ≥ 10:1 and on --pop-2 ≥ 7:1. Every fill is
 * one solid colour: no ramps, no glow.
 */
const POP = {
  '--pop': '#0B1020',
  '--pop-2': '#172554',
  '--pop-3': '#1D4ED8',
  '--pop-4': '#2563EB',
  '--pop-line': '#28366B',
  '--pop-ink': '#F5F7FF',
  '--pop-ink-2': '#BFCBEE',
  '--pop-coral': '#FF4F28',
  '--pop-gold': '#FBBF24',
} as CSSProperties;

const FEATURES = [
  { icon: IconFuelFlame, chip: 'bg-[var(--pop-coral)]', ink: '#0B1020', title: 'Honest fuel math', note: 'Estimates marked ~, unknowns left as —' },
  { icon: IconBarbell, chip: 'bg-[var(--pop-gold)]', ink: '#0B1020', title: 'Strength that compounds', note: 'Programs, e1RM and PRs, set by set' },
  { icon: IconScaleWave, chip: 'bg-[var(--pop-4)]', ink: '#FFFFFF', title: 'Trend over noise', note: 'Smoothed weight and an adaptive TDEE' },
] as const;

/** The brand lockup for the showcase: the mark on its own light tile (it cuts its features in `--bg`). */
function PopLockup({ env }: { env?: AuthStatusDto['env'] | null }) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="grid h-10 w-10 place-items-center rounded-xl bg-bg text-ink">
        <TidemarkMark size={28} />
      </span>
      <span className="display text-[22px] leading-none text-[var(--pop-ink)]" style={{ letterSpacing: '-0.045em', fontWeight: 700 }}>
        Tidemark
      </span>
      <EnvPill env={env} />
    </div>
  );
}

/**
 * Architectural tide bands: three stacked flat waves (navy → cobalt → electric cobalt) with the tangerine datum
 * tick the tide has reached and a gold mark beside it, the same motif as the brand mark. Solid fills only.
 * `showDatum={false}` drops the ticks where the bands sit under the mascot (the compact phone header).
 */
function TideBands({ className, showDatum = true }: { className?: string; showDatum?: boolean }) {
  return (
    <svg viewBox="0 0 600 120" preserveAspectRatio="none" className={className} aria-hidden focusable="false">
      <path d="M0 34 C 100 8, 200 62, 300 34 S 500 6, 600 32 V120 H0 Z" fill="var(--pop-2)" />
      <path d="M0 62 C 120 38, 220 90, 330 60 S 520 38, 600 62 V120 H0 Z" fill="var(--pop-3)" />
      <path d="M0 88 C 110 70, 230 106, 340 86 S 520 70, 600 88 V120 H0 Z" fill="var(--pop-4)" />
      {showDatum ? (
        <>
          <rect x="40" y="22" width="64" height="5" rx="1" fill="var(--pop-coral)" />
          <rect x="112" y="22" width="18" height="5" rx="1" fill="var(--pop-gold)" />
        </>
      ) : null}
    </svg>
  );
}

/**
 * Split frame shared by /login and /setup. Desktop: a flat Midnight Pop showcase (Tide Vanguard, the mark and
 * three feature tiles over architectural tide bands) beside the form, centred in its own half. Phone (390px): the
 * brand row, a compact Tide header band, then the same form card in one thumb-friendly column.
 */
export function AuthFrame({ children, env }: { children: ReactNode; env?: AuthStatusDto['env'] | null }) {
  return (
    <div className="grid min-h-dvh bg-bg lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]" style={POP}>
      {/* ── Brand showcase (desktop) */}
      <section aria-label="About Tidemark" className="relative hidden min-w-0 overflow-hidden bg-[var(--pop)] lg:flex lg:flex-col lg:p-12 xl:p-14">
        <div className="relative z-10">
          <PopLockup env={env} />
        </div>

        <div className="relative z-10 mt-8 flex flex-1 flex-col justify-center">
          <div className="grid max-w-[660px] grid-cols-[minmax(0,1fr)_auto] items-end gap-4 xl:gap-8">
            <div className="min-w-0 pb-2">
              <p className="inline-flex items-center gap-2 rounded-md bg-[var(--pop-gold)] px-2 py-1 text-[11px] font-bold uppercase tracking-[0.14em] text-[#0B1020]">
                Tide, your training companion
              </p>
              <h1 className="display mt-4 text-[46px] leading-[0.98] text-[var(--pop-ink)] xl:text-[60px]">
                Train smarter.
                <br />
                <span className="text-[var(--pop-coral)]">Fuel honestly.</span>
              </h1>
            </div>
            <div className="shrink-0">
              <TideMascot stage="vanguard" mood="training" size={290} ariaLabel="Tide, your training companion, training" className="h-auto w-[150px] xl:w-[210px] 2xl:w-[290px]" />
            </div>
          </div>
          <p className="mt-4 max-w-[40ch] text-[15px] leading-relaxed text-[var(--pop-ink-2)]">{TAGLINE}</p>
          <ul className="mt-7 grid max-w-[440px] gap-2.5">
            {FEATURES.map(({ icon: Icon, chip, ink, title, note }) => (
              <li key={title} className="flex items-center gap-3 rounded-xl border border-[var(--pop-line)] bg-[var(--pop-2)] px-3 py-2.5">
                <span aria-hidden className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${chip}`} style={{ color: ink }}>
                  <Icon size={20} strokeWidth={1.9} style={{ ['--ci' as string]: ink }} />
                </span>
                <span className="min-w-0">
                  <span className="block text-[14px] font-semibold leading-tight text-[var(--pop-ink)]">{title}</span>
                  <span className="mt-0.5 block text-[12.5px] leading-snug text-[var(--pop-ink-2)]">{note}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>

        <TideBands className="pointer-events-none relative z-0 -mx-12 -mb-12 mt-8 h-[120px] w-[calc(100%+6rem)] xl:-mx-14 xl:-mb-14 xl:w-[calc(100%+7rem)]" />
      </section>

      {/* ── Form side: its own column, the card centred in it at every width (no right-edge clipping). */}
      <section className="flex min-h-dvh min-w-0 flex-col justify-between px-5 pb-[calc(1.5rem+env(safe-area-inset-bottom))] pt-[calc(1.5rem+env(safe-area-inset-top))] sm:px-10 lg:px-12">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5 lg:invisible">
            <Wordmark />
            <EnvPill env={env} />
          </div>
          <ThemeToggle />
        </div>

        {/* Compact Tide header (phone and tablet) */}
        <div className="relative mt-4 overflow-hidden rounded-2xl bg-[var(--pop)] lg:hidden">
          <div className="relative z-10 flex items-center gap-3 px-4 pt-3">
            <div className="shrink-0">
              <TideMascot stage="vanguard" mood="training" size={92} ariaLabel="Tide, your training companion, training" />
            </div>
            <div className="min-w-0 pb-7">
              <p className="display text-[24px] leading-[1.02] text-[var(--pop-ink)]">
                Train smarter. <span className="text-[var(--pop-coral)]">Fuel honestly.</span>
              </p>
              <p className="mt-1.5 text-[12.5px] leading-snug text-[var(--pop-ink-2)]">Fuel, strength, cardio and body trends in one place.</p>
            </div>
          </div>
          <TideBands showDatum={false} className="pointer-events-none absolute inset-x-0 bottom-0 h-9 w-full" />
        </div>

        <div className="animate-enter mx-auto flex w-full max-w-[420px] flex-1 flex-col justify-center py-8">
          <div className="card min-w-0 p-5 sm:p-8">{children}</div>
        </div>

        <p className="text-center text-[12px] text-ink-3">Tide, your training companion, keeps every log honest.</p>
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
      className={`rounded-xl border px-3 py-2.5 text-[12.5px] leading-snug ${tone === 'err' ? 'border-err/40 bg-err/5 text-err' : 'border-line bg-surface text-ink-2'}`}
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
