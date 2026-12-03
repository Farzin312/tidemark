'use client';

import type { NutrientTotals } from '@cadence/contracts';
import { ESTIMATE_TIP, fmt, partialTip, UNKNOWN_TIP } from '../../lib/client/format';
import { energyValue, useUnits } from '../../lib/client/units';

/** Tabular quantities with reporting and estimate details available on hover and focus. */
export interface NumProps {
  value: number | null | undefined;
  decimals?: number;
  unit?: string;
  estimated?: boolean;
  partial?: { known: number; total: number } | null;
  /** How the value was calculated or estimated. */
  why?: string;
  className?: string;
  /** Overrides the default unknown tooltip, e.g. for "no weigh-in yet". */
  unknownTip?: string;
  /** @deprecated Coverage is shown inline only when showFraction is true. */
  compact?: boolean;
  showFraction?: boolean;
}

export const NUM_ESTIMATE_CLASS = 'num-est underline decoration-dotted decoration-line-strong underline-offset-4';

export function Num({
  value,
  decimals = 0,
  unit,
  estimated = false,
  partial = null,
  why,
  className = '',
  unknownTip,
  showFraction = false,
}: NumProps) {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    const tip = unknownTip ?? UNKNOWN_TIP;
    return (
      <span className={`num-unknown ${className}`} data-tip={tip} aria-label={`Unknown. ${tip}`} tabIndex={0}>
        —
      </span>
    );
  }

  const body = fmt(value, decimals);
  const coverage = partial && (partial.total === 0 || partial.known < partial.total) ? partial : null;
  const tip = [
    estimated ? why ?? ESTIMATE_TIP : why,
    coverage ? partialTip(coverage.known, coverage.total) : undefined,
  ].filter(Boolean).join('. ');
  const qualifier = coverage ? (estimated ? 'Partial total with estimates: ' : 'At least ') : estimated ? 'About ' : '';
  return (
    <span
      className={`num ${estimated || coverage ? NUM_ESTIMATE_CLASS : ''} ${className}`}
      data-tip={tip || undefined}
      aria-label={tip ? `${qualifier}${body}${unit ? ` ${unit}` : ''}. ${tip}` : undefined}
      tabIndex={tip ? 0 : undefined}
    >
      {body}
      {unit && <span className="ml-[0.22em] text-[max(11px,0.74em)] font-medium tracking-normal text-ink-3">{unit}</span>}
      {showFraction && coverage && coverage.total > 0 ? (
        <span className="num-frac" aria-hidden>{coverage.known}/{coverage.total}</span>
      ) : null}
    </span>
  );
}

export type CoreCode = 'energy_kcal' | 'protein_g' | 'carbohydrate_g' | 'fat_g' | 'fiber_g';

/**
 * Reads the three-state algebra off a `NutrientTotals` payload for one core nutrient.
 *
 * `totals[code]` is the verified (known) sum only (`null` when every contributing item is an estimate),
 * and `estimated_totals[code]` carries what the estimated items add. The displayed value is their sum, so a
 * 306 kcal estimated croissant reads `306 kcal` and 110 verified + 306 estimated reads `416`.
 */
export function totalsState(totals: NutrientTotals | null | undefined, code: CoreCode): {
  value: number | null;
  partial: { known: number; total: number } | null;
  estimated: boolean;
  /** Verified vs estimated split, for the tooltip. Present only when part of the value is an estimate. */
  why?: string;
  /** The verified-only part of `value`. */
  known: number | null;
} {
  if (!totals) return { value: null, partial: null, estimated: false, known: null };
  const known = totals[code];
  const rawEst = totals.estimated_totals?.[code];
  const cov = totals.coverage?.[code];
  const est = typeof rawEst === 'number' && Number.isFinite(rawEst) && (rawEst > 0 || (rawEst === 0 && (cov?.estimated_count ?? 0) > 0)) ? rawEst : null;
  const value = est !== null ? (known ?? 0) + est : known;
  const flagged = totals.unknown.includes(code);
  let partial: { known: number; total: number } | null = null;
  if (cov && cov.total_count > 0 && cov.known_count + cov.estimated_count < cov.total_count) {
    partial = { known: cov.known_count + cov.estimated_count, total: cov.total_count };
  } else if (flagged && value !== null && !(cov && cov.total_count > 0)) {
    // Coverage counts not supplied: still mark the total as a lower bound.
    partial = { known: 0, total: 0 };
  }
  if (est === null) return { value, partial, estimated: false, known };
  const d = code === 'energy_kcal' ? 0 : 1;
  const why = known !== null ? `${fmt(known, d)} verified + ${fmt(est, d)} estimated` : `${fmt(est, d)} estimated (no verified values)`;
  return { value, partial, estimated: true, why, known };
}

/** A nutrient total with its estimate and coverage details. */
export function TotalNum({
  totals,
  code,
  decimals,
  unit,
  className,
  showFraction = false,
  unknownTip,
}: {
  totals: NutrientTotals | null | undefined;
  code: CoreCode;
  decimals?: number;
  unit?: string;
  className?: string;
  compact?: boolean;
  showFraction?: boolean;
  unknownTip?: string;
}) {
  const units = useUnits();
  const state = totalsState(totals, code);
  const d = decimals ?? (code === 'energy_kcal' ? 0 : 1);
  const isEnergy = code === 'energy_kcal';
  const displayValue = isEnergy ? energyValue(state.value, units) : state.value;
  const displayUnit = isEnergy && unit ? units.energy_unit : unit;
  const estRaw = totals?.estimated_totals?.energy_kcal;
  const estDisplay = isEnergy && state.estimated ? energyValue(estRaw ?? null, units) : null;
  const knownDisplay = isEnergy ? energyValue(state.known, units) : state.known;
  const why = units.energy_unit === 'kJ' && estDisplay !== null
    ? knownDisplay !== null
      ? `${fmt(knownDisplay, d)} verified + ${fmt(estDisplay, d)} estimated`
      : `${fmt(estDisplay, d)} estimated (no verified values)`
    : state.why;
  return (
    <Num
      value={displayValue}
      decimals={d}
      unit={displayUnit}
      partial={state.partial}
      estimated={state.estimated}
      why={why}
      className={className}
      unknownTip={unknownTip}
      showFraction={showFraction}
    />
  );
}

/** Signed delta with a real minus sign; null renders the unknown glyph. */
export function Delta({ value, decimals = 0, unit, className = '' }: { value: number | null; decimals?: number; unit?: string; className?: string }) {
  if (value === null || !Number.isFinite(value)) return <Num value={null} className={className} />;
  const sign = value > 0 ? '+' : value < 0 ? '−' : '±';
  return (
    <span className={`num ${className}`}>
      {sign}
      {fmt(Math.abs(value), decimals)}
      {unit ? <span className="ml-[0.22em] text-[max(11px,0.74em)] font-medium text-ink-3">{unit}</span> : null}
    </span>
  );
}
