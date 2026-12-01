'use client';

import { Minus, Pause, Play, Plus, RotateCcw } from 'lucide-react';
import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { fmtClock } from '../../lib/client/format';
import { polar } from '../../lib/client/geometry';
import { useNow } from '../../lib/client/hooks';
import { cx } from '../ui/kit';

export interface RestState {
  /** Absolute end time (ms). The countdown is derived from the clock, so a backgrounded tab never drifts. */
  endsAt: number | null;
  totalS: number;
}

const PRESETS = [60, 90, 120, 180];
const C = 110;
const R = 90;
const LEN = 2 * Math.PI * R;

/** Rest countdown ring with luminous field, 12 refined hour markers, rounded arc cap, and 44px controls. */
export function RestTimer({
  rest,
  onChange,
  preset,
  onPreset,
}: {
  rest: RestState;
  onChange: (next: RestState) => void;
  preset: number;
  onPreset: (seconds: number) => void;
}) {
  const gradId = useId();
  const running = rest.endsAt !== null;
  const now = useNow(200, running);
  const remainingMs = rest.endsAt === null ? 0 : Math.max(0, rest.endsAt - now);
  const remaining = running ? Math.ceil(remainingMs / 1000) : preset;
  const frac = running && rest.totalS > 0 ? Math.min(1, Math.max(0, remainingMs / (rest.totalS * 1000))) : 1;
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

  const capOrigin = polar(C, C, R, 0);
  const ringColor = done ? 'var(--ok)' : 'var(--accent)';

  return (
    <div className="flex flex-col items-center">
      <div
        className="surface-luminous relative w-full max-w-[236px]"
        style={
          {
            ['--glow' as string]: ringColor,
            ['--glow-strength' as string]: running ? '22%' : '14%',
            ['--glow-inset' as string]: '-6%',
          } as CSSProperties
        }
      >
        <svg
          viewBox="0 0 220 220"
          className="block w-full overflow-visible"
          role="timer"
          aria-label={running ? `Rest: ${fmtClock(remaining)} remaining` : `Rest timer set to ${fmtClock(preset)}`}
        >
          <defs>
            <linearGradient id={gradId} gradientUnits="userSpaceOnUse" x1="30" y1="20" x2="190" y2="200">
              <stop offset="0%" stopColor={ringColor} stopOpacity="0.65" />
              <stop offset="100%" stopColor={ringColor} />
            </linearGradient>
          </defs>
          {/* 12 subtle hour markers */}
          {Array.from({ length: 12 }, (_, i) => {
            const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
            const quarter = i % 3 === 0;
            const r1 = 103;
            const r2 = quarter ? 109 : 106.5;
            return (
              <line
                key={i}
                x1={C + r1 * Math.cos(a)}
                y1={C + r1 * Math.sin(a)}
                x2={C + r2 * Math.cos(a)}
                y2={C + r2 * Math.sin(a)}
                stroke="var(--ink-3)"
                strokeWidth={quarter ? 1.5 : 1}
                strokeLinecap="round"
                opacity={quarter ? 0.75 : 0.4}
              />
            );
          })}
          <circle cx={C} cy={C} r={R} fill="none" stroke="var(--line)" strokeWidth={10} />
          <circle
            className="arc-draw"
            cx={C}
            cy={C}
            r={R}
            fill="none"
            stroke={`url(#${gradId})`}
            strokeWidth={10}
            strokeLinecap="round"
            strokeDasharray={`${LEN} ${LEN}`}
            strokeDashoffset={LEN * (1 - frac)}
            transform={`rotate(-90 ${C} ${C})`}
            opacity={frac <= 0.002 ? 0 : 1}
            style={
              {
                ['--len' as string]: LEN,
                transition: running ? 'stroke-dashoffset 220ms linear, stroke 200ms ease-out' : 'stroke-dashoffset 500ms var(--ease-out), stroke 200ms ease-out',
              } as CSSProperties
            }
          />
          {frac > 0.01 ? (
            <g
              style={{
                transform: `rotate(${frac * 360}deg)`,
                transformOrigin: `${C}px ${C}px`,
                transition: running ? 'transform 220ms linear' : 'transform 500ms var(--ease-out)',
              }}
            >
              <circle cx={capOrigin.x} cy={capOrigin.y} r={10} fill={ringColor} opacity={0.22} />
              <circle cx={capOrigin.x} cy={capOrigin.y} r={3.5} fill="var(--bg)" />
            </g>
          ) : null}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <p className="eyebrow !text-[10px]">{done ? 'Go' : running ? 'Rest' : 'Ready'}</p>
          <p className={cx('kin text-[76px] leading-[0.86] text-ink', flash && 'pop', done && '!text-ok')} style={{ fontVariantNumeric: 'tabular-nums' }}>
            {fmtClock(remaining)}
          </p>
          {running && !done ? <p className="num mt-1 text-[10.5px] text-ink-3">of {fmtClock(rest.totalS)}</p> : null}
        </div>
      </div>

      <div className="mt-3 flex items-center gap-1.5">
        <button type="button" className="btn btn-icon !h-11 !min-h-[44px] !w-11" aria-label="15 seconds less" onClick={() => nudge(-15)}>
          <Minus size={16} />
        </button>
        {running ? (
          <button type="button" className="btn btn-primary !min-h-[44px] min-w-[112px]" onClick={() => onChange({ endsAt: null, totalS: rest.totalS })}>
            {done ? <RotateCcw size={15} /> : <Pause size={15} />} {done ? 'Reset' : 'Stop'}
          </button>
        ) : (
          <button type="button" className="btn btn-primary !min-h-[44px] min-w-[112px]" onClick={() => start(preset)}>
            <Play size={15} /> Start
          </button>
        )}
        <button type="button" className="btn btn-icon !h-11 !min-h-[44px] !w-11" aria-label="15 seconds more" onClick={() => nudge(15)}>
          <Plus size={16} />
        </button>
      </div>
      <div role="radiogroup" aria-label="Rest length" className="mt-2.5 flex flex-wrap justify-center gap-1.5">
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
