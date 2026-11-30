import type { NutrientTotals } from '@cadence/contracts';
import { fmt, UNKNOWN_TIP } from '../../lib/client/format';

/**
 * The honest-number grammar (05 §5.4), used for every quantity in the product:
 *   null       → dim "—" with a dotted hairline + tooltip. Never 0.
 *   0          → an ordinary monospace 0.
 *   estimated  → "~" inside a dashed pill.
 *   partial    → "≥" prefix + a known/total micro-indicator (the value is a lower bound).
 * Three independent channels (glyph, line style, weight) — none relies on hue.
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
}

export function Num({ value, decimals = 0, unit, estimated = false, partial = null, why, className = '', unknownTip }: NumProps) {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    const tip = unknownTip ?? UNKNOWN_TIP;
    return (
      <span className={`num-unknown ${className}`} data-tip={tip} aria-label={`Unknown. ${tip}`} tabIndex={0}>
        —
      </span>
    );
  }
  const body = fmt(value, decimals);
  const unitEl = unit ? <span className="ml-[0.28em] text-[0.62em] font-medium tracking-normal text-ink-3">{unit}</span> : null;
  const isPartial = partial !== null && partial.total > 0 && partial.known < partial.total;

  if (estimated) {
    const tip = why ?? 'Estimated — a model output, not a measurement';
    return (
      <span className={`num num-est ${className}`} data-tip={tip} aria-label={`about ${body}${unit ? ` ${unit}` : ''}, estimated`} tabIndex={0}>
        <span className="tilde" aria-hidden>
          ~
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
      {isPartial && partial ? (
        <span
          className="num-frac"
          data-tip={`Lower bound: ${partial.known} of ${partial.total} items report this value. The rest are unknown, not zero.`}
          tabIndex={0}
        >
          {partial.known}/{partial.total}
        </span>
      ) : null}
    </span>
  );
}

export type CoreCode = 'energy_kcal' | 'protein_g' | 'carbohydrate_g' | 'fat_g' | 'fiber_g';

/** Reads the three-state algebra off a `NutrientTotals` payload for one core nutrient. */
export function totalsState(totals: NutrientTotals | null | undefined, code: CoreCode): {
  value: number | null;
  partial: { known: number; total: number } | null;
  estimated: boolean;
} {
  if (!totals) return { value: null, partial: null, estimated: false };
  const value = totals[code];
  const cov = totals.coverage?.[code];
  const flagged = totals.unknown.includes(code);
  let partial: { known: number; total: number } | null = null;
  if (cov && cov.total_count > 0 && cov.known_count + cov.estimated_count < cov.total_count) {
    partial = { known: cov.known_count + cov.estimated_count, total: cov.total_count };
  } else if (flagged && value !== null) {
    // Coverage counts not supplied: still mark the total as a lower bound.
    partial = { known: 0, total: 0 };
  }
  const est = totals.estimated_totals?.[code];
  return { value, partial, estimated: typeof est === 'number' && est > 0 };
}

/** `<Num>` bound to a `NutrientTotals` field, with ≥ when any contributing item is unknown. */
export function TotalNum({
  totals,
  code,
  decimals,
  unit,
  className,
}: {
  totals: NutrientTotals | null | undefined;
  code: CoreCode;
  decimals?: number;
  unit?: string;
  className?: string;
}) {
  const state = totalsState(totals, code);
  const d = decimals ?? (code === 'energy_kcal' ? 0 : 1);
  if (state.partial && state.partial.total === 0 && state.value !== null) {
    return (
      <span className={`num ${className ?? ''}`}>
        <span className="num-gte" data-tip="Lower bound: at least one logged item has no value for this. Unknown is not zero." tabIndex={0}>
          ≥
        </span>
        {fmt(state.value, d)}
        {unit ? <span className="ml-[0.28em] text-[0.62em] font-medium tracking-normal text-ink-3">{unit}</span> : null}
      </span>
    );
  }
  return <Num value={state.value} decimals={d} unit={unit} partial={state.partial} estimated={state.estimated && !state.partial} className={className} />;
}

/** Signed delta with a real minus sign; null renders the unknown glyph. */
export function Delta({ value, decimals = 0, unit, className = '' }: { value: number | null; decimals?: number; unit?: string; className?: string }) {
  if (value === null || !Number.isFinite(value)) return <Num value={null} className={className} />;
  const sign = value > 0 ? '+' : value < 0 ? '−' : '±';
  return (
    <span className={`num ${className}`}>
      {sign}
      {fmt(Math.abs(value), decimals)}
      {unit ? <span className="ml-[0.28em] text-[0.62em] font-medium text-ink-3">{unit}</span> : null}
    </span>
  );
}
