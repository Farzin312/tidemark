'use client';

import { useEffect, useState } from 'react';

export type CelebrateTone = 'gold' | 'accent' | 'cobalt' | 'ok';

export interface CelebrateOptions {
  /** Viewport coordinates of the burst origin. Defaults to upper-centre of the screen. */
  x?: number;
  y?: number;
  tone?: CelebrateTone;
  /** Short caption that rises with the burst, e.g. "New e1RM". */
  label?: string;
}

const EVENT = 'cadence:celebrate';

/** Fire a celebratory burst from anywhere (PRs, finished workouts, macro targets hit, accepted goals). */
export function celebrate(opts: CelebrateOptions = {}): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<CelebrateOptions>(EVENT, { detail: opts }));
}

/** Burst from the centre of an element (usually the button that was just pressed). */
export function celebrateFrom(el: Element | null | undefined, opts: Omit<CelebrateOptions, 'x' | 'y'> = {}): void {
  if (!el) return celebrate(opts);
  const r = el.getBoundingClientRect();
  celebrate({ ...opts, x: r.left + r.width / 2, y: r.top + r.height / 2 });
}

/**
 * Fires at most once per key per device (e.g. "macros:2026-11-30"), so reloading a finished day
 * doesn't celebrate again.
 */
export function celebrateOnce(key: string, opts: CelebrateOptions = {}): boolean {
  if (typeof window === 'undefined') return false;
  const storageKey = `cadence.celebrated.${key}`;
  try {
    if (window.localStorage.getItem(storageKey)) return false;
    window.localStorage.setItem(storageKey, '1');
  } catch {
    /* storage blocked: celebrate anyway, it is only confetti */
  }
  celebrate(opts);
  return true;
}

interface Bit {
  dx: number;
  dy: number;
  rot: number;
  color: string;
  delay: number;
  round: boolean;
}

interface Burst extends Required<Pick<CelebrateOptions, 'x' | 'y' | 'tone'>> {
  id: number;
  label: string | null;
  bits: Bit[];
}

const PALETTE: Record<CelebrateTone, string[]> = {
  gold: ['var(--gold)', 'var(--accent)', 'var(--amber)', 'var(--ink)'],
  accent: ['var(--accent)', 'var(--gold)', 'var(--ink)', 'var(--cobalt)'],
  cobalt: ['var(--cobalt)', 'var(--accent)', 'var(--gold)', 'var(--ink)'],
  ok: ['var(--ok)', 'var(--gold)', 'var(--accent)', 'var(--ink)'],
};

const RING: Record<CelebrateTone, string> = { gold: 'var(--gold)', accent: 'var(--accent)', cobalt: 'var(--cobalt)', ok: 'var(--ok)' };

function makeBits(tone: CelebrateTone): Bit[] {
  const colors = PALETTE[tone];
  return Array.from({ length: 22 }, (_, i) => {
    const angle = (i / 22) * Math.PI * 2 + (Math.random() - 0.5) * 0.5;
    const reach = 70 + Math.random() * 95;
    return {
      dx: Math.cos(angle) * reach,
      // Bias upward, then let "gravity" pull the far end down a little.
      dy: Math.sin(angle) * reach * 0.85 - 26 + Math.random() * 30,
      rot: (Math.random() - 0.5) * 900,
      color: colors[i % colors.length] ?? 'var(--accent)',
      delay: Math.random() * 90,
      round: i % 4 === 0,
    };
  });
}

/**
 * Mounted once in the shell. Pure CSS/SVG: a ring that opens, confetti that scatters, and an optional caption.
 * Under `prefers-reduced-motion` the particles are skipped and only the caption shows, briefly and still.
 */
export function CelebrateLayer() {
  const [bursts, setBursts] = useState<Burst[]>([]);

  useEffect(() => {
    let seq = 0;
    const timers = new Set<number>();
    const onFire = (event: Event) => {
      const o = (event as CustomEvent<CelebrateOptions>).detail ?? {};
      const tone = o.tone ?? 'gold';
      const id = ++seq;
      const burst: Burst = {
        id,
        x: o.x ?? window.innerWidth / 2,
        y: o.y ?? Math.min(window.innerHeight * 0.36, 320),
        tone,
        label: o.label ?? null,
        bits: makeBits(tone),
      };
      setBursts((list) => [...list.slice(-3), burst]);
      const t = window.setTimeout(() => {
        timers.delete(t);
        setBursts((list) => list.filter((b) => b.id !== id));
      }, 1900);
      timers.add(t);
    };
    window.addEventListener(EVENT, onFire);
    return () => {
      window.removeEventListener(EVENT, onFire);
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, []);

  if (bursts.length === 0) return null;
  return (
    <div className="pointer-events-none fixed inset-0 z-[95] overflow-hidden" aria-hidden>
      {bursts.map((b) => (
        <div key={b.id} className="absolute" style={{ left: b.x, top: b.y }}>
          <span className="burst-ring" style={{ borderColor: RING[b.tone] }} />
          <span className="burst-ring burst-ring-2" style={{ borderColor: RING[b.tone] }} />
          <span className="burst-bits">
            {b.bits.map((bit, i) => (
              <span
                key={i}
                className="confetti-bit"
                style={{
                  background: bit.color,
                  borderRadius: bit.round ? '50%' : 1,
                  width: bit.round ? 7 : 6,
                  height: bit.round ? 7 : 12,
                  animationDelay: `${bit.delay}ms`,
                  ['--dx' as string]: `${bit.dx}px`,
                  ['--dy' as string]: `${bit.dy}px`,
                  ['--rot' as string]: `${bit.rot}deg`,
                }}
              />
            ))}
          </span>
          {b.label ? <span className="burst-label pr-shimmer">{b.label}</span> : null}
        </div>
      ))}
    </div>
  );
}
