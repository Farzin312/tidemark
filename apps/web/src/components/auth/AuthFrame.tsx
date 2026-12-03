'use client';

import { Eye, EyeOff } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';
import { api, type AuthStatusDto } from '../../lib/client/api';
import { ThemeToggle, Wordmark } from '../shell/ShellFrame';
import { tideArtPath, TideMascot, type TidePose } from '../mascot/TideMascot';
import { TidemarkMark } from '../ui/CadenceIcons';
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

/**
 * Midnight Pop: the showcase's own flat palette (Midnight Navy, Electric Cobalt, Vibrant Tangerine, Sunburst
 * Gold). Like Tide's fur and kit it is fixed, so the showcase reads the same on the light and the dark canvas.
 * Text pairs: --pop-ink on --pop is at least 17:1, --pop-ink-2 on --pop and --pop-panel at least 9:1. Every
 * fill is one solid colour: no ramps, no glow, no blur.
 */
const POP = {
  '--pop': '#0B1020',
  '--pop-panel': '#111936',
  '--pop-chip': '#131C3A',
  '--pop-line': '#28366B',
  '--pop-line-2': '#3B4C8C',
  '--pop-4': '#2563EB',
  '--pop-ink': '#F5F7FF',
  '--pop-ink-2': '#BFCBEE',
  '--pop-coral': '#FF4F28',
  '--pop-gold': '#FBBF24',
} as CSSProperties;

// ─────────────────────────────────────────────────────────────── single moving hero choreography

interface Beat {
  id: string;
  pose: TidePose;
  /** Horizontal stage offset relative to center (-26% .. +26%). */
  xPct: number;
  facing: 1 | -1;
  travelMs: number;
  holdMs: number;
  running?: boolean;
  celebrating?: boolean;
}

const CHOREOGRAPHY: readonly Beat[] = [
  { id: 'run-right', pose: 'running', xPct: 24, facing: 1, travelMs: 2400, holdMs: 2500, running: true },
  { id: 'train', pose: 'training', xPct: 24, facing: 1, travelMs: 220, holdMs: 3200 },
  { id: 'run-left', pose: 'running', xPct: -24, facing: -1, travelMs: 2500, holdMs: 2600, running: true },
  { id: 'flex', pose: 'flex', xPct: -24, facing: 1, travelMs: 220, holdMs: 2800 },
  { id: 'run-home', pose: 'running', xPct: 0, facing: 1, travelMs: 1800, holdMs: 1900, running: true },
  { id: 'celebrate', pose: 'celebrating', xPct: 0, facing: 1, travelMs: 220, holdMs: 3000, celebrating: true },
];

const HERO_POSES: readonly TidePose[] = ['running', 'training', 'flex', 'celebrating'];

/** A media query read through `useSyncExternalStore`: `null` on the server and during hydration. */
function useMedia(query: string): boolean | null {
  const subscribe = useCallback(
    (notify: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', notify);
      return () => list.removeEventListener('change', notify);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => null,
  );
}

/**
 * Visibility- and viewport-aware Boy Tide stage choreography.
 * Pauses automatically when hidden off-screen, backgrounded in another tab, or under reduced motion.
 */
function useHeroChoreography(live: boolean) {
  const reduced = useMedia('(prefers-reduced-motion: reduce)');
  const [step, setStep] = useState(-1);
  const [inView, setInView] = useState(true);
  const [docVisible, setDocVisible] = useState(true);
  const stageRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const node = stageRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([entry]) => setInView(Boolean(entry?.isIntersecting)), { threshold: 0.05 });
    io.observe(node);
    return () => io.disconnect();
  }, [live]);

  useEffect(() => {
    const syncVis = () => setDocVisible(document.visibilityState === 'visible');
    syncVis();
    document.addEventListener('visibilitychange', syncVis);
    return () => document.removeEventListener('visibilitychange', syncVis);
  }, []);

  useEffect(() => {
    if (!live || reduced !== false) return;
    for (const pose of HERO_POSES) {
      const img = new window.Image();
      img.decoding = 'async';
      img.src = tideArtPath(pose, 'boy', true);
    }
    const raf = window.requestAnimationFrame(() => setStep(0));
    return () => window.cancelAnimationFrame(raf);
  }, [live, reduced]);

  useEffect(() => {
    if (!live || reduced !== false || !inView || !docVisible || step < 0) return;
    const active = CHOREOGRAPHY[step % CHOREOGRAPHY.length] ?? CHOREOGRAPHY[0]!;
    const timer = window.setTimeout(() => setStep((s) => (s + 1) % CHOREOGRAPHY.length), active.holdMs);
    return () => window.clearTimeout(timer);
  }, [live, reduced, inView, docVisible, step]);

  const beat: Beat =
    reduced === true || !live || step < 0
      ? { id: 'stand', pose: 'standing', xPct: 0, facing: 1, travelMs: 0, holdMs: 0 }
      : (CHOREOGRAPHY[step % CHOREOGRAPHY.length] ?? CHOREOGRAPHY[0]!);

  return {
    stageRef,
    beat,
    paused: !inView || !docVisible,
    staticOnly: reduced === true || !live,
    advance: () => {
      if (reduced === false && live) setStep((s) => (s < 0 ? 0 : (s + 1) % CHOREOGRAPHY.length));
    },
  };
}

// ─────────────────────────────────────────────────────────────── art pieces

const STAR = 'M12 0 L15.1 8.9 L24 12 L15.1 15.1 L12 24 L8.9 15.1 L0 12 L8.9 8.9 Z';

/** A flat 4-point star that twinkles in place (still under reduced motion). */
function Spark({ className, size, color, delay }: { className: string; size: number; color: string; delay: number }) {
  return (
    <svg
      aria-hidden
      focusable="false"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      className={`auth-spark-twinkle pointer-events-none absolute ${className}`}
      style={{ animationDelay: `${delay}ms` }}
    >
      <path d={STAR} fill={color} />
    </svg>
  );
}

/** Single moving Boy Tide stage along an open-air Cobalt baseline track. */
function KineticStage({ live, size, heightClass }: { live: boolean; size: number; heightClass: string }) {
  const { stageRef, beat, paused, staticOnly, advance } = useHeroChoreography(live);
  const trackStyle = {
    transform: `translate3d(${beat.xPct}%, 0, 0)`,
    '--track-ms': `${beat.travelMs}ms`,
  } as CSSProperties;

  return (
    <div ref={stageRef} className={`relative w-full select-none overflow-hidden ${heightClass}`}>
      {/* Flat Cobalt track line with single Tangerine datum tick */}
      <span aria-hidden className="pointer-events-none absolute inset-x-4 bottom-3 h-[2px] rounded-full bg-[var(--pop-4)]">
        <span className="absolute left-1/2 top-0 h-1.5 w-8 -translate-x-1/2 rounded-b bg-[var(--pop-coral)]" />
      </span>

      <div className="auth-runner-track relative flex h-full w-full items-end justify-center pb-3" style={trackStyle}>
        <button
          type="button"
          onClick={advance}
          aria-label="Boy Tide training animation. Click to switch move."
          className="tide-mascot-btn group relative flex flex-col items-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--pop-gold)]"
        >
          {beat.celebrating && !paused ? (
            <>
              <Spark className="-left-7 top-4" size={16} color="var(--pop-gold)" delay={0} />
              <Spark className="-right-7 top-2" size={14} color="var(--pop-4)" delay={350} />
              <Spark className="-right-3 top-14" size={10} color="var(--pop-coral)" delay={700} />
            </>
          ) : null}

          {beat.running && !paused ? (
            <span
              aria-hidden
              className={`pointer-events-none absolute top-1/2 flex flex-col gap-1.5 ${beat.facing === 1 ? '-left-8 items-end' : '-right-8 items-start'}`}
            >
              <span className="auth-speed-dash block h-[3px] w-7 rounded-full bg-[var(--pop-4)]" />
              <span className="auth-speed-dash block h-[2px] w-4 rounded-full bg-[var(--pop-coral)]" style={{ animationDelay: '180ms' }} />
            </span>
          ) : null}

          <span className="block transition-transform duration-200" style={{ transform: `scaleX(${beat.facing})` }}>
            {live ? (
              <TideMascot
                gender="boy"
                stage="vanguard"
                pose={beat.pose}
                costume="training"
                kit="cobalt"
                accessory="none"
                aura="none"
                animated={!staticOnly && !paused}
                size={size}
                ariaLabel=""
              />
            ) : (
              <span aria-hidden className="block aspect-square" style={{ width: size }} />
            )}
          </span>
        </button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── mobile header hero

function MobileShowcase({ live }: { live: boolean }) {
  return (
    <section aria-label="Meet Tide" className="tide-on-dark auth-rise auth-stagger-1 relative mt-4 overflow-hidden rounded-2xl border border-[var(--pop-line)] bg-[var(--pop)] px-5 pb-3 pt-4 lg:hidden">
      <p className="display text-[20px] leading-tight text-[var(--pop-ink)] min-[390px]:text-[22px]">
        Train smarter. <span className="text-[var(--pop-coral)]">Fuel honestly.</span>
      </p>
      <KineticStage live={live} size={132} heightClass="mt-1 h-[156px]" />
    </section>
  );
}

// ─────────────────────────────────────────────────────────────── frame

/** The brand lockup for the showcase: the mark on its own light tile (it cuts its features in `--bg`). */
function PopLockup({ env }: { env?: AuthStatusDto['env'] | null }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-bg text-ink">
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
 * Split frame shared by /login and /setup.
 * Desktop: open-air Midnight Navy stage with a single animated Boy Tide moving across a clean track.
 * Phone (390px): compact header banner with the same unobstructed Boy Tide kinetic track.
 */
export function AuthFrame({ children, env }: { children: ReactNode; env?: AuthStatusDto['env'] | null }) {
  const desktop = useMedia('(min-width: 1024px)');
  return (
    <div className="grid min-h-dvh bg-bg lg:grid-cols-[minmax(0,1.02fr)_minmax(0,1fr)]" style={POP}>
      {/* Clean open-air showcase (desktop) */}
      <section
        aria-label="About Tidemark"
        className="tide-on-dark relative hidden min-w-0 bg-[var(--pop)] lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col lg:justify-between lg:gap-6 lg:overflow-hidden lg:p-10 xl:p-14"
      >
        <div className="auth-rise flex items-center justify-between gap-4">
          <PopLockup env={env} />
        </div>

        <div className="flex min-h-0 flex-col justify-center gap-6">
          <div className="auth-rise auth-stagger-1">
            <h1 className="display text-[clamp(2.4rem,3.5vw,3.6rem)] leading-[0.98] text-[var(--pop-ink)]">
              Train smarter.
              <br />
              <span className="text-[var(--pop-coral)]">Fuel honestly.</span>
            </h1>
            <p className="mt-3 max-w-[34ch] text-[15px] leading-snug text-[var(--pop-ink-2)]">
              Fuel, lifts, cardio and body trends in one workspace.
            </p>
          </div>
          <KineticStage live={desktop === true} size={236} heightClass="h-[272px]" />
        </div>

        <p className="auth-rise auth-stagger-3 text-[12.5px] font-medium text-[var(--pop-ink-2)]">
          Training · Nutrition · Body Trends · AI Coach
        </p>
      </section>

      {/* Form side: centered in its own column */}
      <section className="flex min-h-dvh min-w-0 flex-col justify-between px-5 pb-[calc(1.5rem+env(safe-area-inset-bottom))] pt-[calc(1.25rem+env(safe-area-inset-top))] sm:px-10 lg:px-12">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5 lg:invisible">
            <Wordmark />
            <EnvPill env={env} />
          </div>
          <ThemeToggle />
        </div>

        <MobileShowcase live={desktop === false} />

        <div className="mx-auto flex w-full max-w-[440px] flex-1 flex-col justify-center py-5 sm:py-8">
          <div className="auth-rise auth-stagger-1 min-w-0 rounded-3xl border border-line-strong bg-elevated p-6 shadow-[var(--shadow-lip-strong)] sm:p-8">
            {children}
          </div>
        </div>

        <p className="text-center text-[12px] text-ink-3">Tide, your training companion, keeps every log honest.</p>
      </section>
    </div>
  );
}

/** The architectural card header: mark and eyebrow, a bold display heading and one calm helper line. */
export function AuthCardHeader({ eyebrow, title, children }: { eyebrow: string; title: string; children?: ReactNode }) {
  return (
    <header className="auth-rise auth-stagger-2">
      <p className="inline-flex items-center gap-2 text-[12px] font-semibold text-ink-2">
        <span aria-hidden className="grid h-7 w-7 place-items-center rounded-lg border border-line bg-bg text-ink">
          <TidemarkMark size={20} />
        </span>
        {eyebrow}
      </p>
      <h2 className="display mt-4 text-[28px] leading-[1.04] text-ink sm:text-[32px]">{title}</h2>
      {children ? <p className="mt-2 text-[14px] leading-snug text-ink-2">{children}</p> : null}
    </header>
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

/** A local validation line for the auth forms, styled like `InlineError`. */
export function FormHint({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="rounded-xl border border-err/45 bg-err/5 px-3 py-2 text-[12.5px] font-medium text-err">
      {children}
    </p>
  );
}

/** The quiet `or` rule between a federated sign-in button and the form below it. */
export function OrDivider() {
  return (
    <div className="flex items-center gap-3 text-[12px] font-semibold uppercase tracking-[0.14em] text-ink-3" aria-hidden>
      <span className="h-px flex-1 bg-line" /> or <span className="h-px flex-1 bg-line" />
    </div>
  );
}

export function GoogleG() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden focusable="false">
      <path d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615z" />
      <path d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18z" />
      <path d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332z" />
      <path d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58z" />
    </svg>
  );
}
