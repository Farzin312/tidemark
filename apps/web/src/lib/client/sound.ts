'use client';

export type SoundEffect = 'tap' | 'log' | 'hydrate' | 'pr' | 'workout' | 'medal' | 'goal' | 'streak' | 'level_up' | 'error';

const STORAGE_KEY = 'tidemark.sound_effects';
const CHANGE_EVENT = 'tidemark:sound-preference';
let sessionOverride: boolean | undefined;
let audio: AudioContext | undefined;

export function isSoundEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  if (sessionOverride !== undefined) return sessionOverride;
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function setSoundEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  const previous = isSoundEnabled();
  try {
    window.localStorage.setItem(STORAGE_KEY, String(enabled));
    sessionOverride = undefined;
  } catch {
    // Some private views allow reads but deny writes. Keep their toggle live for this tab.
    sessionOverride = enabled;
  }
  if (previous !== enabled) window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: enabled }));
}

export function syncSoundPreference(prefValue: unknown): void {
  if (typeof prefValue === 'boolean') setSoundEnabled(prefValue);
}

export function subscribeSoundPreference(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handleStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) listener();
  };
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener('storage', handleStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener('storage', handleStorage);
  };
}

interface Cue {
  notes: readonly number[];
  wave: OscillatorType;
  spacing: number;
  decay: number;
  volume: number;
  overtone: number;
  bendTo?: number;
}

// Frequencies are in Hz. The quiet, short-lived overtone supplies the mallet attack.
const CUES: Record<SoundEffect, Cue> = {
  tap:      { notes: [440], wave: 'sine', spacing: 0, decay: .040, volume: .055, overtone: 3 },
  log:      { notes: [523.25, 783.99], wave: 'sine', spacing: .085, decay: .19, volume: .085, overtone: 2 },
  hydrate:  { notes: [698.46], wave: 'sine', spacing: 0, decay: .24, volume: .08, overtone: 3, bendTo: 1046.5 },
  pr:       { notes: [523.25, 659.25, 783.99, 1046.5], wave: 'triangle', spacing: .095, decay: .24, volume: .085, overtone: 2 },
  workout:  { notes: [587.33, 739.99, 880, 1174.66], wave: 'triangle', spacing: .12, decay: .36, volume: .075, overtone: 2 },
  medal:    { notes: [659.25, 830.61, 987.77, 1318.51], wave: 'sine', spacing: .085, decay: .36, volume: .07, overtone: 3 },
  goal:     { notes: [523.25, 783.99, 987.77, 1046.5], wave: 'sine', spacing: .115, decay: .26, volume: .08, overtone: 2 },
  streak:   { notes: [392, 493.88, 587.33, 783.99], wave: 'triangle', spacing: .08, decay: .22, volume: .075, overtone: 2 },
  level_up: { notes: [523.25, 659.25, 783.99, 1046.5, 1318.51], wave: 'sine', spacing: .09, decay: .32, volume: .08, overtone: 3 },
  error:    { notes: [146.83, 123.47], wave: 'sine', spacing: .13, decay: .095, volume: .065, overtone: 2 },
};

function context(): AudioContext | undefined {
  if (!audio || audio.state === 'closed') {
    const Constructor = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Constructor) audio = new Constructor();
  }
  return audio;
}

// A save often finishes after the initiating gesture. Unlock on that gesture so its
// eventual acknowledgement also works in Safari. Later gestures recover interruptions.
function unlock(): void {
  if (!isSoundEnabled() || audio?.state === 'running') return;
  try {
    const ctx = context();
    if (ctx && ctx.state !== 'running') void ctx.resume().catch(() => {});
  } catch {
    // Audio is optional on devices without a usable output.
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('pointerup', unlock, { passive: true, capture: true });
  window.addEventListener('keydown', unlock, { capture: true });
}

function strike(ctx: AudioContext, cue: Cue, hz: number, start: number, harmonic: boolean): void {
  const oscillator = ctx.createOscillator();
  const gain = ctx.createGain();
  const multiplier = harmonic ? cue.overtone : 1;
  const end = start + cue.decay * (harmonic ? .65 : 1);
  oscillator.type = harmonic ? 'sine' : cue.wave;
  oscillator.frequency.setValueAtTime(hz * multiplier, start);
  if (cue.bendTo) oscillator.frequency.exponentialRampToValueAtTime(cue.bendTo * multiplier, start + .04);
  gain.gain.setValueAtTime(.0001, start);
  gain.gain.exponentialRampToValueAtTime(cue.volume * (harmonic ? .19 : 1), start + .006);
  gain.gain.exponentialRampToValueAtTime(.0001, end);
  oscillator.connect(gain);
  gain.connect(ctx.destination);
  oscillator.onended = () => {
    oscillator.disconnect();
    gain.disconnect();
  };
  oscillator.start(start);
  oscillator.stop(end);
}

export function playSound(effect: SoundEffect): void {
  if (typeof window === 'undefined' || !isSoundEnabled()) return;
  try {
    // A background refresh before the first interaction must never queue a delayed fanfare.
    if (audio?.state !== 'running' && window.navigator.userActivation?.isActive === false) return;
    const ctx = context();
    if (!ctx) return;
    const requestedAt = performance.now();
    const play = () => {
      if (ctx.state !== 'running' || !isSoundEnabled() || performance.now() - requestedAt > 450) return;
      const cue = CUES[effect];
      const start = ctx.currentTime + .008;
      cue.notes.forEach((hz, index) => {
        const at = start + index * cue.spacing;
        strike(ctx, cue, hz, at, false);
        strike(ctx, cue, hz, at, true);
      });
    };
    if (ctx.state === 'running') play();
    else void ctx.resume().then(play).catch(() => {});
  } catch {
    // The action that earned the cue succeeds even if the audio device disappears.
  }
}
