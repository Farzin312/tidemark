'use client';

import { ChevronDown, Play, RotateCcw, SkipForward, Timer, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import { playSound } from '../../lib/client/sound';
import { fmtClock } from '../../lib/client/format';
import { useNow } from '../../lib/client/hooks';
import { cx } from '../ui/kit';

export interface RestState {
  /** Absolute end time (ms). The countdown is derived from the clock, so a backgrounded tab never drifts. */
  endsAt: number | null;
  totalS: number;
}

export const REST_MUTED_KEY = 'cadence.rest-muted.v1';
/** When on, logging a working set starts the rest countdown on its own. */
export const REST_AUTO_KEY = 'cadence.rest-auto.v1';

/** Chime and vibrate once when a rest countdown reaches zero. Renders nothing. */
export function RestAlert({ rest, muted }: { rest: RestState; muted: boolean }) {
  const running = rest.endsAt !== null;
  const now = useNow(250, running);
  const done = rest.endsAt !== null && now >= rest.endsAt;
  const fired = useRef<number | null>(null);
  useEffect(() => {
    if (!done || rest.endsAt === null || fired.current === rest.endsAt) return;
    fired.current = rest.endsAt;
    try {
      navigator.vibrate?.([120, 60, 120]);
    } catch {
      /* vibration is optional */
    }
    if (!muted) playSound('streak');
  }, [done, rest.endsAt, muted]);
  return null;
}

export const REST_PRESETS = [60, 90, 120, 180] as const;

interface RestClock {
  running: boolean;
  done: boolean;
  /** Whole seconds left while running; the preset while idle. */
  remaining: number;
  /** 1 → 0 across the countdown; 0 while idle. */
  frac: number;
}

function useRestClock(rest: RestState, preset: number): RestClock {
  const running = rest.endsAt !== null;
  const now = useNow(250, running);
  const remainingMs = rest.endsAt === null ? 0 : Math.max(0, rest.endsAt - now);
  return {
    running,
    done: running && remainingMs === 0,
    remaining: running ? Math.ceil(remainingMs / 1000) : preset,
    frac: running && rest.totalS > 0 ? Math.min(1, Math.max(0, remainingMs / (rest.totalS * 1000))) : 0,
  };
}

/**
 * The rest timer at rest: one compact pill in the session header (`1:30`). It never takes more room than
 * this while idle; tapping it opens `RestBar`, and a running countdown shows the bar on its own.
 */
export function RestPill({ rest, preset, open, controls, onToggle }: { rest: RestState; preset: number; open: boolean; controls: string; onToggle: () => void }) {
  const clock = useRestClock(rest, preset);
  return (
    <button
      type="button"
      className={cx(
        'tactile inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full border px-3 transition-colors',
        clock.done ? 'border-coral bg-coral-soft text-coral-ink' : clock.running ? 'border-accent text-accent-ink' : open ? 'border-ink-3 text-ink' : 'border-line text-ink-2 hover:border-ink-3 hover:text-ink',
      )}
      aria-expanded={open || clock.running}
      aria-controls={controls}
      aria-label={clock.running ? (clock.done ? 'Rest finished. Show the rest timer' : `Rest: ${fmtClock(clock.remaining)} remaining. Show the rest timer`) : `Rest timer, ${fmtClock(preset)}. Show the rest timer`}
      title="Rest timer"
      onClick={onToggle}
    >
      <Timer size={14} aria-hidden />
      <span className="num kin text-[17px] leading-none">{clock.done ? 'Go' : fmtClock(clock.remaining)}</span>
    </button>
  );
}

/**
 * The rest timer in use: a slim bar under the session header with the countdown, ±15 s and Skip. `expanded`
 * adds the rest lengths, auto-start and the chime switch. The parent renders it only while a rest is running or
 * the pill was tapped.
 */
export function RestBar({
  id,
  rest,
  preset,
  expanded,
  muted,
  autoStart,
  onStart,
  onStop,
  onNudge,
  onPreset,
  onToggleMute,
  onAutoStart,
  onToggleExpanded,
}: {
  id: string;
  rest: RestState;
  preset: number;
  expanded: boolean;
  muted: boolean;
  autoStart: boolean;
  onStart: () => void;
  onStop: () => void;
  onNudge: (deltaSeconds: number) => void;
  onPreset: (seconds: number) => void;
  onToggleMute: () => void;
  onAutoStart: (next: boolean) => void;
  onToggleExpanded: () => void;
}) {
  const optionsId = useId();
  const clock = useRestClock(rest, preset);
  const tone = clock.done ? 'text-coral-ink' : clock.running ? 'text-accent-ink' : 'text-ink-2';

  return (
    <div id={id} className="rise relative border-t border-line" role="group" aria-label="Rest timer">
      <div className="flex flex-wrap items-center justify-between gap-2 py-1.5">
        <p className="flex min-w-0 items-center gap-2" role="timer" aria-label={clock.running ? `Rest: ${fmtClock(clock.remaining)} remaining` : `Rest timer ready, ${fmtClock(preset)}`}>
          <svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true" className="shrink-0">
            <circle cx="16" cy="16" r="13" fill="none" stroke="var(--line-strong)" strokeWidth="3" />
            {clock.running && (
              <circle cx="16" cy="16" r="13" fill="none" stroke={clock.done ? 'var(--coral)' : 'var(--accent)'}
                strokeWidth="3" pathLength="100" strokeDasharray="100"
                strokeDashoffset={clock.done ? 0 : 100 * (1 - clock.frac)} transform="rotate(-90 16 16)" />
            )}
          </svg>
          <span className={cx('eyebrow !text-[10px]', clock.done ? '!text-coral-ink' : clock.running ? '!text-accent-ink' : undefined)}>{clock.done ? 'Go' : clock.running ? 'Rest' : 'Ready'}</span>
          <span className={cx('num kin text-[36px] font-bold leading-none', tone)}>{fmtClock(clock.remaining)}</span>
          {clock.running && !clock.done ? <span className="num hidden text-[11.5px] text-ink-3 min-[420px]:inline">of {fmtClock(rest.totalS)}</span> : null}
        </p>
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" className="btn btn-quiet btn-sm num !px-2" onClick={() => onNudge(-15)} aria-label="15 seconds less rest">
            −15s
          </button>
          <button type="button" className="btn btn-quiet btn-sm num !px-2" onClick={() => onNudge(15)} aria-label="15 seconds more rest">
            +15s
          </button>
          {clock.running ? (
            <button type="button" className="btn btn-sm !px-2.5" onClick={onStop} aria-label={clock.done ? 'Reset the rest timer' : 'Skip the rest'}>
              {clock.done ? <RotateCcw size={13} aria-hidden /> : <SkipForward size={13} aria-hidden />} {clock.done ? 'Reset' : 'Skip'}
            </button>
          ) : (
            <button type="button" className="btn btn-sm !px-2.5" onClick={onStart} aria-label={`Start a ${preset} second rest`}>
              <Play size={12} aria-hidden /> Start
            </button>
          )}
          <button type="button" className="btn btn-quiet btn-icon btn-sm" aria-expanded={expanded} aria-controls={optionsId} aria-label="Rest length, auto-start and chime" onClick={onToggleExpanded}>
            <ChevronDown size={15} className={cx('transition-transform', expanded && 'rotate-180')} aria-hidden />
          </button>
        </div>
      </div>
      {expanded ? (
        <div id={optionsId} className="flex flex-wrap items-center gap-2 pb-2">
          <div role="radiogroup" aria-label="Rest length" className="flex shrink-0 gap-1.5">
            {REST_PRESETS.map((sec) => (
              <button key={sec} type="button" role="radio" aria-checked={preset === sec} data-on={preset === sec} data-tone="quiet" className="pill num shrink-0" onClick={() => onPreset(sec)}>
                {fmtClock(sec)}
              </button>
            ))}
          </div>
          <span className="mx-0.5 h-5 w-px shrink-0 bg-line" aria-hidden />
          <button
            type="button"
            role="switch"
            aria-checked={autoStart}
            data-on={autoStart}
            data-tone="quiet"
            className="pill shrink-0"
            title="Start the countdown automatically after each working set"
            onClick={() => onAutoStart(!autoStart)}
          >
            Auto-start {autoStart ? 'on' : 'off'}
          </button>
          <button type="button" role="switch" aria-checked={!muted} data-on={!muted} data-tone="quiet" className="pill shrink-0" title={muted ? 'Chime muted' : 'Chime on'} onClick={onToggleMute}>
            {muted ? <VolumeX size={13} aria-hidden /> : <Volume2 size={13} aria-hidden />} Chime {muted ? 'off' : 'on'}
          </button>
        </div>
      ) : null}
    </div>
  );
}
