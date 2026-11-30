'use client';

import { useLocalState } from './hooks';

/**
 * Reference max heart rate for zone maths. Device-local; the server contract has no field for it.
 * null = not set → zones render as unknown rather than being guessed.
 */
export function useMaxHr(): [number | null, (next: number | null) => void] {
  return useLocalState<number | null>('cadence.maxhr.v1', null);
}

/** Coarse age-based estimate (220 − age). Always presented as an estimate the user can overwrite. */
export function estimateMaxHr(birthYear: number | null | undefined, now: Date = new Date()): number | null {
  if (!birthYear || birthYear < 1900) return null;
  const age = now.getFullYear() - birthYear;
  return age >= 10 && age <= 100 ? 220 - age : null;
}
