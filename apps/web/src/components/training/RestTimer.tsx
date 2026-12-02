'use client';

import { ChevronDown, Play, RotateCcw, SkipForward, Timer, Volume2, VolumeX } from 'lucide-react';
import { useId } from 'react';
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
        'tactile inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full border px-3 transition-colors [@media(pointer:fine)]:md:min-h-[36px]',
        clock.done ? 'border-ok text-ok' : clock.running ? 'border-accent text-accent-ink' : open ? 'border-ink-3 text-ink' : 'border-line text-ink-2 hover:border-ink-3 hover:text-ink',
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
  const tone = clock.done ? 'text-ok' : clock.running ? 'text-ink' : 'text-ink-2';

  return (
    <div id={id} className="rise relative border-t border-line" role="group" aria-label="Rest timer">
      {clock.running ? (
        <span
          className="pointer-events-none absolute inset-x-0 top-[-1px] h-[2px] origin-left transition-transform duration-300 ease-linear"
          style={{ background: clock.done ? 'var(--ok)' : 'var(--accent)', transform: `scaleX(${clock.done ? 1 : clock.frac})` }}
          aria-hidden
        />
      ) : null}
      <div className="flex items-center justify-between gap-2 py-1.5">
        <p className="flex min-w-0 items-baseline gap-2" role="timer" aria-label={clock.running ? `Rest: ${fmtClock(clock.remaining)} remaining` : `Rest timer ready, ${fmtClock(preset)}`}>
          <span className={cx('eyebrow !text-[10px]', clock.done ? '!text-ok' : clock.running ? '!text-accent-ink' : undefined)}>{clock.done ? 'Go' : clock.running ? 'Rest' : 'Ready'}</span>
          <span className={cx('num kin text-[28px] leading-none', tone)}>{fmtClock(clock.remaining)}</span>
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
        <div id={optionsId} className="-mx-1 flex items-center gap-1.5 overflow-x-auto px-1 pb-2">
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
            onClick={() => {
              if (!autoStart && !muted) primeRestAudio();
              onAutoStart(!autoStart);
            }}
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
