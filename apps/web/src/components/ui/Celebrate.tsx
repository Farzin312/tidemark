'use client';

import type { MedalTier } from '@cadence/domain';
import { useEffect, useState, type CSSProperties } from 'react';
import { playSound, type SoundEffect } from '../../lib/client/sound';
import { MedalArt } from '../gamification/MedalArt';
import { TideMascot } from '../mascot/TideMascot';

export type CelebrateTone = 'gold' | 'accent' | 'cobalt' | 'ok' | 'pr' | 'workout' | 'medal' | 'streak' | 'goal' | 'hydrate' | 'level_up' | 'quest' | 'combo' | 'costume' | 'ring';

export interface CelebrateOptions {
  /** Viewport coordinates of the acknowledgement. Defaults to upper-centre of the screen. */
  x?: number;
  y?: number;
  tone?: CelebrateTone;
  label?: string;
  detail?: string;
  sound?: SoundEffect | false;
  medalId?: string;
  medalTier?: MedalTier;
}

const EVENT = 'cadence:celebrate';
const MILESTONES = {
  gold: { title: 'Personal record!', color: 'gold', sound: 'pr' },
  accent: { title: 'Workout complete!', color: 'accent', sound: 'workout' },
  cobalt: { title: 'Hydration logged', color: 'cobalt', sound: 'hydrate' },
  ok: { title: 'Logged!', color: 'accent', sound: 'log' },
  pr: { title: 'Personal record!', color: 'gold', sound: 'pr' },
  workout: { title: 'Workout complete!', color: 'accent', sound: 'workout' },
  medal: { title: 'Medal earned!', color: 'gold', sound: 'medal' },
  streak: { title: 'Streak milestone!', color: 'coral', sound: 'streak' },
  goal: { title: 'Goal reached!', color: 'accent', sound: 'goal' },
  hydrate: { title: 'Hydration milestone!', color: 'cobalt', sound: 'hydrate' },
  quest: { title: 'Quest complete!', color: 'accent', sound: 'goal' },
  combo: { title: 'Daily combo earned!', color: 'gold', sound: 'streak' },
  costume: { title: 'Wardrobe unlock!', color: 'coral', sound: 'medal' },
  ring: { title: 'Tide ring closed!', color: 'cobalt', sound: 'goal' },
  level_up: { title: 'Tide leveled up!', color: 'accent', sound: 'level_up' },
} as const satisfies Record<CelebrateTone, { title: string; color: string; sound: SoundEffect }>;

export function celebrate(opts: CelebrateOptions = {}): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<CelebrateOptions>(EVENT, { detail: opts }));
}

export function celebrateFrom(el: Element | null | undefined, opts: Omit<CelebrateOptions, 'x' | 'y'> = {}): void {
  if (!el) return celebrate(opts);
  const r = el.getBoundingClientRect();
  celebrate({ ...opts, x: r.left + r.width / 2, y: r.top + r.height / 2 });
}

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

const BURST_PATHS = ['M0 -5 3 0 0 5 -3 0Z', 'M-5 -3 0 0 5 -3 5 1 0 4 -5 1Z', 'M0 -6 2 -2 6 0 2 2 0 6 -2 2 -6 0 -2 -2Z'];
const BURST_COLORS = ['accent', 'coral', 'gold', 'cobalt'];
const BURSTS = Array.from({ length: 14 }, (_, i) => {
  const angle = (i * 2 * Math.PI) / 14;
  const radius = i % 2 ? 40 : 54;
  return { path: BURST_PATHS[i % 3], color: BURST_COLORS[i % 4], x: Math.cos(angle) * radius, y: Math.sin(angle) * radius, spin: i * 19 };
});

const MOTION = `
@media (prefers-reduced-motion: no-preference) {
  .tide-milestone-card { animation: tide-milestone-card 2500ms ease-out both; }
  .tide-milestone-shard { animation: tide-milestone-shard 760ms cubic-bezier(.18,.67,.29,1) both; }
  @keyframes tide-milestone-card {
    0% { opacity: 0; transform: translateY(8px) scale(.97); }
    10%, 88% { opacity: 1; transform: translateY(0) scale(1); }
    100% { opacity: 0; transform: translateY(-5px); }
  }
  @keyframes tide-milestone-shard {
    0% { opacity: 0; transform: scale(.5); }
    12% { opacity: 1; }
    100% { opacity: 0; transform: translate(var(--dx), var(--dy)) rotate(var(--spin)); }
  }
}
`;

interface Celebration extends CelebrateOptions { id: number }

export function subscribeCelebrations(setActive: (active: Celebration | null) => void) {
  let id = 0;
  let timeout: number | undefined;
  const queue: Celebration[] = [];
  function playNext() {
    const next = queue.shift();
    setActive(next ?? null);
    if (!next) { timeout = undefined; return; }
    const milestone = MILESTONES[next.tone ?? (next.medalId ? 'medal' : 'gold')];
    if (next.sound !== false) playSound(next.sound ?? milestone.sound);
    timeout = window.setTimeout(playNext, 2500);
  }
  const show = (event: Event) => {
    queue.push({ ...(event as CustomEvent<CelebrateOptions>).detail, id: ++id });
    if (timeout === undefined) playNext();
  };
  window.addEventListener(EVENT, show);
  return () => {
    window.removeEventListener(EVENT, show);
    window.clearTimeout(timeout);
  };
}

export function CelebrateLayer() {
  const [active, setActive] = useState<Celebration | null>(null);
  useEffect(() => subscribeCelebrations(setActive), []);

  const milestone = MILESTONES[active?.tone ?? (active?.medalId ? 'medal' : 'gold')];
  const title = active?.label ?? milestone.title;
  return (
    <div className="pointer-events-none fixed inset-0 z-[95] overflow-hidden">
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{active && [title, active.detail].filter(Boolean).join('. ')}</div>
      {active && (
        <div key={active.id} aria-hidden className="absolute w-[min(18rem,calc(100%-1.5rem))] -translate-x-1/2 -translate-y-1/2"
          style={{
            left: `clamp(min(50%, 9.75rem), ${active.x == null ? '50%' : active.x + 'px'}, max(50%, calc(100% - 9.75rem)))`,
            top: `clamp(calc(env(safe-area-inset-top) + 4rem), ${active.y == null ? '18%' : active.y + 'px'}, calc(100% - 4rem))`,
          }}>
          <style>{MOTION}</style>
          <div className="tide-milestone-card flex items-center gap-3 rounded-2xl border border-line-strong border-l-[5px] bg-elevated px-4 py-3 shadow-[0_3px_0_var(--line-strong)]" style={{ borderLeftColor: `var(--${milestone.color})` }}>
            <div className="relative shrink-0">
              {active.medalId ? <MedalArt id={active.medalId} tier={active.medalTier ?? 'gold'} size={60} /> : <TideMascot stage="rookie" pose="celebrating" animated hideShadow size={68} />}
              <svg viewBox="-58 -58 116 116" aria-hidden className="absolute left-1/2 top-1/2 h-[116px] w-[116px] -translate-x-1/2 -translate-y-1/2 overflow-visible motion-reduce:hidden">
                {BURSTS.map(({ path, x, y, spin, color }, i) => (
                  <path key={i} d={path} fill={`var(--${color})`} className="tide-milestone-shard"
                    style={{ '--dx': x + 'px', '--dy': y + 'px', '--spin': spin + 'deg' } as CSSProperties} />
                ))}
              </svg>
            </div>
            <div className="min-w-0">
              <p className="line-clamp-2 text-base font-bold leading-tight tracking-tight text-ink">{title}</p>
              {active.detail && <p className="mt-1 line-clamp-2 text-[13px] leading-snug text-ink-2">{active.detail}</p>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
