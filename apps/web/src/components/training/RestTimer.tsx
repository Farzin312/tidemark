'use client';

import { Minus, Pause, Play, Plus, RotateCcw, Timer, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { fmtClock } from '../../lib/client/format';
import { polar } from '../../lib/client/geometry';
import { useLocalState, useNow } from '../../lib/client/hooks';
import { cx } from '../ui/kit';

export interface RestState {
  /** Absolute end time (ms). The countdown is derived from the clock, so a backgrounded tab never drifts. */
  endsAt: number | null;
  totalS: number;
}

export const REST_MUTED_KEY = 'cadence.rest-muted.v1';
/** When on, logging a working set starts the rest countdown on its own. */
export const REST_AUTO_KEY = 'cadence.rest-auto.v1';

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new Ctx();
  }
  return sharedAudioCtx;
}

/** Unlock Web Audio inside a user gesture so the end-of-rest chime is not blocked by autoplay policies. */
export function primeRestAudio(): void {
  try {
    const ctx = getAudioContext();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
  } catch {
    /* Web Audio unavailable */
  }
}

/** Synthesize a subtle two-tone sine/triangle bell chime when rest completes. */
export function playRestChime(): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const trigger = () => {
      try {
        const now = ctx.currentTime;
        const tones: { freq: number; delay: number; duration: number; type: OscillatorType; peak: number }[] = [
          { freq: 659.25, delay: 0, duration: 0.34, type: 'triangle', peak: 0.14 },
          { freq: 880, delay: 0.15, duration: 0.5, type: 'sine', peak: 0.12 },
        ];
        for (const t of tones) {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = t.type;
          osc.frequency.setValueAtTime(t.freq, now + t.delay);
          gain.gain.setValueAtTime(0.0001, now + t.delay);
          gain.gain.exponentialRampToValueAtTime(t.peak, now + t.delay + 0.018);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + t.delay + t.duration);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + t.delay);
          osc.stop(now + t.delay + t.duration + 0.02);
        }
      } catch {
        /* ignore audio synthesis failures */
      }
    };
    if (ctx.state === 'suspended') {
      void ctx
        .resume()
        .then(trigger)
        .catch(() => undefined);
    } else {
      trigger();
    }
  } catch {
    /* Web Audio unavailable or blocked by autoplay policy */
  }
}

export const REST_PRESETS = [60, 90, 120, 180] as const;
const C = 110;
const R = 90;
const LEN = 2 * Math.PI * R;

/** Rest countdown ring with luminous field, 12 refined hour markers, rounded arc cap, and 44px controls. */
export function RestTimer({
  rest,
  onChange,
  preset,
  onPreset,
  muted: controlledMuted,
  onToggleMute,
  suppressAlert = false,
  autoStart,
  onAutoStart,
}: {
  rest: RestState;
  onChange: (next: RestState) => void;
  preset: number;
  onPreset: (seconds: number) => void;
  muted?: boolean;
  onToggleMute?: () => void;
  /** Set true when a parent (e.g. LiveSession) already handles the single-fire audio/vibration alert. */
  suppressAlert?: boolean;
  /** Optional "Auto-start rest" switch; rendered only when both are provided. */
  autoStart?: boolean;
  onAutoStart?: (next: boolean) => void;
}) {
  const gradId = useId();
  const [localMuted, setLocalMuted] = useLocalState<boolean>(REST_MUTED_KEY, false);
  const muted = controlledMuted ?? localMuted;
  const toggleMute = () => {
    if (muted) primeRestAudio();
    if (onToggleMute) onToggleMute();
    else setLocalMuted(!localMuted);
  };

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
    if (!suppressAlert) {
      try {
        navigator.vibrate?.([120, 60, 120]);
      } catch {
        /* vibration is a nicety */
      }
      if (!muted) playRestChime();
    }
    setFlash(true);
    const t = window.setTimeout(() => setFlash(false), 1400);
    return () => window.clearTimeout(t);
  }, [done, rest.endsAt, muted, suppressAlert]);

  const start = (seconds: number) => {
    if (!muted) primeRestAudio();
    onChange({ endsAt: Date.now() + seconds * 1000, totalS: seconds });
  };
  const nudge = (delta: number) => {
    if (!muted) primeRestAudio();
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
      <div className="mt-2.5 flex flex-wrap items-center justify-center gap-1.5">
        <div role="radiogroup" aria-label="Rest length" className="flex flex-wrap justify-center gap-1.5">
          {REST_PRESETS.map((s) => (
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
        <button
          type="button"
          className="btn btn-quiet btn-icon btn-sm !h-9 !w-9"
          aria-label={muted ? 'Unmute rest chime' : 'Mute rest chime'}
          aria-pressed={muted}
          title={muted ? 'Chime muted — tap to enable' : 'Chime on — tap to mute'}
          onClick={toggleMute}
        >
          {muted ? <VolumeX size={15} className="text-ink-3" /> : <Volume2 size={15} />}
        </button>
      </div>
      {autoStart !== undefined && onAutoStart ? (
        <button
          type="button"
          role="switch"
          aria-checked={autoStart}
          data-on={autoStart}
          className="pill mt-2 min-h-[44px] lg:min-h-[38px]"
          title="Start the countdown automatically after each working set"
          onClick={() => {
            if (!autoStart && !muted) primeRestAudio();
            onAutoStart(!autoStart);
          }}
        >
          <Timer size={13} aria-hidden /> Auto-start rest {autoStart ? 'on' : 'off'}
        </button>
      ) : null}
    </div>
  );
}
