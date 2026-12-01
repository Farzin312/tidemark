'use client';

import { useEffect, useState } from 'react';

export type CelebrateTone = 'gold' | 'accent' | 'cobalt' | 'ok';

export interface CelebrateOptions {
  /** Viewport coordinates of the acknowledgement. Defaults to upper-centre of the screen. */
  x?: number;
  y?: number;
  /** `gold` (a new PR) and `accent` (a finished workout) are milestones. Other tones are ignored. */
  tone?: CelebrateTone;
  /** Short badge caption, e.g. "New e1RM". */
  label?: string;
}

const EVENT = 'cadence:celebrate';

/**
 * Acknowledge a genuine milestone — a new PR or a finished workout. Routine saves are confirmed by their
 * toast, not by this layer, so the confirmation tones (`ok`, `cobalt`) render nothing.
 */
export function celebrate(opts: CelebrateOptions = {}): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<CelebrateOptions>(EVENT, { detail: opts }));
}

/** Acknowledge from the centre of an element (usually the control that was just pressed). */
export function celebrateFrom(el: Element | null | undefined, opts: Omit<CelebrateOptions, 'x' | 'y'> = {}): void {
  if (!el) return celebrate(opts);
  const r = el.getBoundingClientRect();
  celebrate({ ...opts, x: r.left + r.width / 2, y: r.top + r.height / 2 });
}

/** Fires at most once per key per device, so reloading a finished day doesn't acknowledge it again. */
export function celebrateOnce(key: string, opts: CelebrateOptions = {}): boolean {
  if (typeof window === 'undefined') return false;
  const storageKey = `cadence.celebrated.${key}`;
  try {
    if (window.localStorage.getItem(storageKey)) return false;
    window.localStorage.setItem(storageKey, '1');
  } catch {
    /* storage blocked: acknowledge anyway */
  }
  celebrate(opts);
  return true;
}

interface Halo {
  id: number;
  x: number;
  y: number;
  color: string;
  label: string | null;
}

const MILESTONE: Partial<Record<CelebrateTone, string>> = { gold: 'var(--gold)', accent: 'var(--accent)' };

/**
 * Mounted once in the shell. One hairline halo opens from the origin (~500 ms) and a crisp ink badge names
 * the milestone, then both leave. No particles. Under `prefers-reduced-motion` only the still badge shows.
 */
export function CelebrateLayer() {
  const [halos, setHalos] = useState<Halo[]>([]);

  useEffect(() => {
    let seq = 0;
    const timers = new Set<number>();
    const onFire = (event: Event) => {
      const o = (event as CustomEvent<CelebrateOptions>).detail ?? {};
      const color = MILESTONE[o.tone ?? 'gold'];
      if (!color) return;
      const id = ++seq;
      const pad = 72;
      const x = Math.min(window.innerWidth - pad, Math.max(pad, o.x ?? window.innerWidth / 2));
      const y = Math.max(96, o.y ?? Math.min(window.innerHeight * 0.36, 320));
      setHalos((list) => [...list.slice(-1), { id, x, y, color, label: o.label ?? null }]);
      const t = window.setTimeout(() => {
        timers.delete(t);
        setHalos((list) => list.filter((h) => h.id !== id));
      }, 1750);
      timers.add(t);
    };
    window.addEventListener(EVENT, onFire);
    return () => {
      window.removeEventListener(EVENT, onFire);
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, []);

  if (halos.length === 0) return null;
  return (
    <div className="pointer-events-none fixed inset-0 z-[95] overflow-hidden" aria-hidden>
      {halos.map((h) => (
        <div key={h.id} className="absolute" style={{ left: h.x, top: h.y, ['--halo' as string]: h.color }}>
          <span className="halo-ring" />
          {h.label ? (
            <span className="halo-badge">
              <i />
              {h.label}
            </span>
          ) : null}
        </div>
      ))}
    </div>
  );
}
