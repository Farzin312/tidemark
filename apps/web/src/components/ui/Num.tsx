'use client';

import type { NutrientTotals } from '@cadence/contracts';
import { ESTIMATE_TIP, fmt, partialTip, UNKNOWN_TIP } from '../../lib/client/format';
import { energyValue, useUnits } from '../../lib/client/units';

/**
 * The honest-number grammar (05 §5.4), used for every quantity in the product:
 *   null       → dim "—" with an explanation tooltip on hover/focus. Never 0.
 *   0          → an ordinary tabular 0.
 *   estimated  → subtle "~" prefix with a tooltip on hover/focus.
 *   partial    → "≥" prefix + coverage info (inline fraction in detail tables, or tooltip-only when `compact`).
 */
export interface NumProps {
  value: number | null | undefined;
  decimals?: number;
  unit?: string;
  estimated?: boolean;
  partial?: { known: number; total: number } | null;
  /** Why this number is an estimate (shown as the tooltip). */
  why?: string;
  className?: string;
  /** Overrides the default unknown tooltip, e.g. for "no weigh-in yet". */
  unknownTip?: string;
  /** Compact display (e.g. meal headers & rows): hides inline `k/n` fraction and folds coverage into the tooltip. */
  compact?: boolean;
  /** Explicitly show or hide the inline `k/n` coverage fraction (defaults to `!compact`). */
  showFraction?: boolean;
}

export function Num({
  value,
  decimals = 0,
  unit,
  estimated = false,
  partial = null,
  why,
  className = '',
  unknownTip,
  compact = false,
  showFraction,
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
  const unitEl = unit ? <span className="ml-[0.22em] text-[max(11px,0.74em)] font-medium tracking-normal text-ink-3">{unit}</span> : null;
  const isPartial = partial !== null && partial.total > 0 && partial.known < partial.total;
  const renderFraction = showFraction ?? !compact;

  if (estimated) {
    const baseTip = why ?? ESTIMATE_TIP;
    const tip = isPartial && partial && !renderFraction ? `${partial.known} of ${partial.total} items reported · ${baseTip}` : baseTip;
    return (
      <span
        className={`num num-est ${className}`}
        data-tip={tip}
        aria-label={`about ${isPartial ? 'at least ' : ''}${body}${unit ? ` ${unit}` : ''}, estimated`}
        tabIndex={0}
      >
        <span className="tilde" aria-hidden>
          ~
        </span>
        {body}
        {unitEl}
        {isPartial && partial && renderFraction ? (
          <span className="num-frac" data-tip={partialTip(partial.known, partial.total)} aria-hidden>
            {partial.known}/{partial.total}
          </span>
        ) : null}
      </span>
    );
  }

  if (isPartial && partial && !renderFraction) {
    const coverageTip = `${partial.known} of ${partial.total} items reported (lower bound)`;
    return (
      <span
        className={`num num-est ${className}`}
        data-tip={coverageTip}
        aria-label={`at least ${body}${unit ? ` ${unit}` : ''}, ${coverageTip}`}
        tabIndex={0}
      >
        <span className="num-gte" aria-hidden>
          ≥
        </span>
        {body}
        {unitEl}
      </span>
    );
  }

  return (
    <span className={`num ${className}`}>
      {isPartial ? (
        <span className="num-gte" aria-label="at least">
          ≥
        </span>
      ) : null}
      {body}
      {unitEl}
      {isPartial && partial && renderFraction ? (
        <span className="num-frac" data-tip={partialTip(partial.known, partial.total)} tabIndex={0}>
          {partial.known}/{partial.total}
        </span>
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
 * 306 kcal estimated croissant reads `~306 kcal` (never `—`) and 110 verified + 306 estimated reads `~416`.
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
  const est = typeof rawEst === 'number' && Number.isFinite(rawEst) && rawEst > 0 ? rawEst : null;
  const value = est !== null ? (known ?? 0) + est : known;
  const cov = totals.coverage?.[code];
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
  const why = known !== null && known > 0 ? `${fmt(known, d)} verified + ~${fmt(est, d)} estimated` : 'Estimated values (not lab-verified)';
  return { value, partial, estimated: true, why, known };
}

/** `<Num>` bound to a `NutrientTotals` field: `~` when any part is estimated, `≥` when any contributing item is unknown. */
export function TotalNum({
  totals,
  code,
  decimals,
  unit,
  className,
  compact = false,
  showFraction,
}: {
  totals: NutrientTotals | null | undefined;
  code: CoreCode;
  decimals?: number;
  unit?: string;
  className?: string;
  compact?: boolean;
  showFraction?: boolean;
}) {
  const units = useUnits();
  const state = totalsState(totals, code);
  const d = decimals ?? (code === 'energy_kcal' ? 0 : 1);
  const isEnergy = code === 'energy_kcal';
  const displayValue = isEnergy ? energyValue(state.value, units) : state.value;
  const displayUnit = isEnergy && unit === 'kcal' ? units.energy_unit : unit;
  const estRaw = totals?.estimated_totals?.energy_kcal;
  const estDisplay = isEnergy && typeof estRaw === 'number' && Number.isFinite(estRaw) && estRaw > 0 ? energyValue(estRaw, units) : null;
  const knownDisplay = isEnergy ? energyValue(state.known, units) : state.known;
  const why =
    isEnergy && units.energy_unit === 'kJ' && state.estimated && knownDisplay !== null && knownDisplay > 0 && estDisplay !== null
      ? `${fmt(knownDisplay, d)} verified + ~${fmt(estDisplay, d)} estimated`
      : state.why;
  if (state.partial && state.partial.total === 0 && displayValue !== null && !state.estimated) {
    return (
      <span className={`num num-est ${className ?? ''}`} data-tip={partialTip(0, 0)} tabIndex={0}>
        <span className="num-gte" aria-hidden>
          ≥
        </span>
        {fmt(displayValue, d)}
        {displayUnit ? <span className="ml-[0.22em] text-[max(11px,0.74em)] font-medium tracking-normal text-ink-3">{displayUnit}</span> : null}
      </span>
    );
  }
  const partial = state.partial && state.partial.total > 0 ? state.partial : null;
  return (
    <Num
      value={displayValue}
      decimals={d}
      unit={displayUnit}
      partial={partial}
      estimated={state.estimated}
      why={why}
      className={className}
      compact={compact}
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
