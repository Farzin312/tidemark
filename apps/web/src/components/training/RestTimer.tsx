'use client';

import { Minus, Pause, Play, Plus, RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { fmtClock } from '../../lib/client/format';
import { useNow } from '../../lib/client/hooks';
import { cx } from '../ui/kit';

export interface RestState {
  /** Absolute end time (ms). The countdown is derived from the clock, so a backgrounded tab never drifts. */
  endsAt: number | null;
  totalS: number;
}

const PRESETS = [60, 90, 120, 180];
const R = 92;
const LEN = 2 * Math.PI * R;

/** Giant rest countdown ring. Presets, ±15 s, and a single buzz when it reaches zero. */
export function RestTimer({ rest, onChange, preset, onPreset }: { rest: RestState; onChange: (next: RestState) => void; preset: number; onPreset: (seconds: number) => void }) {
  const running = rest.endsAt !== null;
  const now = useNow(200, running);
  const remainingMs = rest.endsAt === null ? 0 : Math.max(0, rest.endsAt - now);
  const remaining = running ? Math.ceil(remainingMs / 1000) : preset;
  const frac = running && rest.totalS > 0 ? Math.min(1, remainingMs / (rest.totalS * 1000)) : 1;
  const done = running && remainingMs === 0;
  const buzzed = useRef<number | null>(null);
  const [flash, setFlash] = useState(false);

  useEffect(() => {
    if (!done || rest.endsAt === null || buzzed.current === rest.endsAt) return;
    buzzed.current = rest.endsAt;
    try {
      navigator.vibrate?.([120, 60, 120]);
    } catch {
      /* vibration is a nicety */
    }
    setFlash(true);
    const t = window.setTimeout(() => setFlash(false), 1400);
    return () => window.clearTimeout(t);
  }, [done, rest.endsAt]);

  const start = (seconds: number) => onChange({ endsAt: Date.now() + seconds * 1000, totalS: seconds });
  const nudge = (delta: number) => {
    if (!running || rest.endsAt === null) return onPreset(Math.max(15, preset + delta));
    const base = Math.max(Date.now(), rest.endsAt);
    const nextEnd = Math.max(Date.now() + 1000, base + delta * 1000);
    onChange({ endsAt: nextEnd, totalS: Math.max(rest.totalS + delta, Math.ceil((nextEnd - Date.now()) / 1000)) });
  };

  return (
    <div className="flex flex-col items-center">
      <div className="relative w-full max-w-[250px]">
        <svg viewBox="0 0 220 220" className="block w-full" role="timer" aria-label={running ? `Rest: ${fmtClock(remaining)} remaining` : `Rest timer set to ${fmtClock(preset)}`}>
          {Array.from({ length: 60 }, (_, i) => {
            const a = (i / 60) * Math.PI * 2 - Math.PI / 2;
            const major = i % 5 === 0;
            const r1 = 104;
            const r2 = major ? 109.5 : 107;
            return <line key={i} x1={110 + r1 * Math.cos(a)} y1={110 + r1 * Math.sin(a)} x2={110 + r2 * Math.cos(a)} y2={110 + r2 * Math.sin(a)} stroke="var(--ink-3)" strokeWidth={major ? 1.6 : 0.8} opacity={major ? 0.9 : 0.5} />;
          })}
          <circle cx={110} cy={110} r={R} fill="none" stroke="var(--line)" strokeWidth={10} />
          <circle
            cx={110}
            cy={110}
            r={R}
            fill="none"
            stroke={done ? 'var(--ok)' : 'var(--accent)'}
            strokeWidth={10}
            strokeLinecap="butt"
            strokeDasharray={LEN}
            strokeDashoffset={LEN * (1 - frac)}
            transform="rotate(-90 110 110)"
            style={{ transition: 'stroke-dashoffset 220ms linear, stroke 200ms' }}
          />
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <p className="eyebrow !text-[10px]">{done ? 'Go' : running ? 'Rest' : 'Rest · ready'}</p>
          <p className={cx('kin text-[82px] leading-[0.86] text-ink', flash && 'pop', done && '!text-ok')} style={{ fontVariantNumeric: 'tabular-nums' }}>
            {fmtClock(remaining)}
          </p>
          {running && !done ? <p className="num mt-1 text-[10.5px] text-ink-3">of {fmtClock(rest.totalS)}</p> : null}
        </div>
      </div>

      <div className="mt-3 flex items-center gap-1.5">
        <button type="button" className="btn btn-icon" aria-label="15 seconds less" onClick={() => nudge(-15)}>
          <Minus size={16} />
        </button>
        {running ? (
          <button type="button" className="btn btn-primary min-w-[112px]" onClick={() => onChange({ endsAt: null, totalS: rest.totalS })}>
            {done ? <RotateCcw size={15} /> : <Pause size={15} />} {done ? 'Reset' : 'Stop'}
          </button>
        ) : (
          <button type="button" className="btn btn-primary min-w-[112px]" onClick={() => start(preset)}>
            <Play size={15} /> Start
          </button>
        )}
        <button type="button" className="btn btn-icon" aria-label="15 seconds more" onClick={() => nudge(15)}>
          <Plus size={16} />
        </button>
      </div>
      <div role="radiogroup" aria-label="Rest length" className="mt-2.5 flex gap-1.5">
        {PRESETS.map((s) => (
          <button
            key={s}
            type="button"
            role="radio"
            aria-checked={preset === s}
            data-on={preset === s}
            className="pill num"
            onClick={() => {
              onPreset(s);
              if (running) start(s);
            }}
          >
            {s}s
          </button>
        ))}
      </div>
    </div>
  );
}
