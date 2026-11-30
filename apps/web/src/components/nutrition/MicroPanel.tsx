import { NUTRIENT_REGISTRY, type NutrientCode } from '@cadence/domain';
import type { NutritionDayDto } from '@cadence/contracts';
import { fmt } from '../../lib/client/format';
import { Num } from '../ui/Num';
import { cx } from '../ui/kit';

interface Spec {
  label: string;
  /** Candidate codes, first match wins (the day payload or the registry). */
  codes: string[];
  /** Upper-limit nutrients are read as "stay under", not "reach". */
  limit?: boolean;
}

const PANEL: Spec[] = [
  { label: 'Potassium', codes: ['potassium_mg', 'potassium'] },
  { label: 'Sodium', codes: ['sodium_mg', 'sodium'], limit: true },
  { label: 'Iron', codes: ['iron', 'iron_mg'] },
  { label: 'Calcium', codes: ['calcium', 'calcium_mg'] },
  { label: 'Vitamin D', codes: ['vit_d', 'vitamin_d'] },
  { label: 'Magnesium', codes: ['magnesium', 'magnesium_mg'] },
  { label: 'Vitamin C', codes: ['vit_c', 'vitamin_c'] },
  { label: 'Zinc', codes: ['zinc', 'zinc_mg'] },
  { label: 'B12', codes: ['vit_b12', 'vitamin_b12'] },
  { label: 'Folate', codes: ['folate'] },
  { label: 'Fiber', codes: ['fiber_g'] },
  { label: 'Omega-3', codes: ['omega_3', 'omega3_g', 'omega_3_g', 'epa_dha'] },
];

interface Row {
  spec: Spec;
  code: string | null;
  amount: number | null;
  unit: string;
  known: number;
  total: number;
  reference: number | null;
  tracked: boolean;
}

function rowsFor(day: NutritionDayDto): Row[] {
  const byCode = new Map(day.micronutrients.map((m) => [m.code, m]));
  return PANEL.map((spec) => {
    const hit = spec.codes.map((c) => byCode.get(c)).find(Boolean);
    const regCode = spec.codes.find((c) => c in NUTRIENT_REGISTRY) as NutrientCode | undefined;
    const reg = regCode ? NUTRIENT_REGISTRY[regCode] : null;
    if (hit) {
      return { spec, code: hit.code, amount: hit.amount, unit: hit.unit, known: hit.known_count, total: hit.known_count + hit.unknown_count, reference: reg?.referenceDailyIntake ?? null, tracked: true };
    }
    if (spec.codes[0] === 'fiber_g') {
      const cov = day.totals.coverage?.fiber_g;
      return {
        spec,
        code: 'fiber_g',
        amount: day.totals.fiber_g,
        unit: 'g',
        known: cov ? cov.known_count + cov.estimated_count : 0,
        total: cov?.total_count ?? 0,
        reference: day.targets?.fiber_g ?? reg?.referenceDailyIntake ?? null,
        tracked: true,
      };
    }
    return { spec, code: regCode ?? null, amount: null, unit: reg?.unit ?? '', known: 0, total: 0, reference: reg?.referenceDailyIntake ?? null, tracked: reg !== null };
  });
}

/**
 * Micronutrient Coverage Panel. Two separate facts per nutrient: how much is known to have been eaten
 * (bar, vs an informational reference) and how much of the diary reports it at all (coverage ticks).
 */
export function MicroPanel({ day }: { day: NutritionDayDto }) {
  const rows = rowsFor(day);
  return (
    <div className="panel px-4 py-4 sm:px-6 sm:py-5">
      <ul className="grid gap-x-10 md:grid-cols-2">
        {rows.map((r) => {
          const partial = r.total > 0 && r.known < r.total;
          const pct = r.amount !== null && r.reference ? (r.amount / r.reference) * 100 : null;
          const decimals = r.unit === 'mg' && (r.amount ?? 0) >= 100 ? 0 : r.unit === 'g' ? 1 : (r.amount ?? 0) >= 100 ? 0 : 1;
          const over = r.spec.limit && pct !== null && pct > 100;
          return (
            <li key={r.spec.label} className="border-b border-line py-3 last:border-b-0 md:[&:nth-last-child(2)]:border-b-0">
              <div className="flex items-baseline justify-between gap-3">
                <p className="flex items-center gap-2 text-[13.5px] font-semibold text-ink">
                  {r.spec.label}
                  {r.spec.limit ? <span className="chip !h-[18px] !px-1.5 !text-[9.5px]">limit</span> : null}
                </p>
                <p className="text-[14px] text-ink">
                  {r.tracked ? (
                    <Num value={r.amount} decimals={decimals} unit={r.unit} partial={partial ? { known: r.known, total: r.total } : null} unknownTip={r.total === 0 ? 'Nothing logged reports this nutrient yet' : undefined} />
                  ) : (
                    <Num value={null} unknownTip="Not in this instance's nutrient registry, so it is never estimated or shown as 0" />
                  )}
                </p>
              </div>
              <div className="mt-2 flex items-center gap-3">
                {/* amount vs reference */}
                <div
                  className={cx('relative h-[7px] flex-1 overflow-hidden rounded-full', pct === null ? 'hatch' : 'bg-line')}
                  role="img"
                  aria-label={pct === null ? `${r.spec.label}: unknown` : `${r.spec.label}: ${Math.round(pct)} percent of reference${partial ? ', lower bound' : ''}`}
                >
                  {pct !== null ? (
                    <>
                      <div className="h-full rounded-full transition-[width] duration-700 ease-spring" style={{ width: `${Math.min(100, pct)}%`, background: over ? 'var(--attn)' : 'var(--ink)' }} />
                      {partial && pct < 100 ? (
                        <div className="absolute top-0 h-full w-5" style={{ left: `${Math.min(96, pct)}%`, backgroundImage: 'repeating-linear-gradient(90deg, var(--ink-3) 0 2px, transparent 2px 5px)' }} />
                      ) : null}
                    </>
                  ) : null}
                </div>
                <span className="num w-[52px] text-right text-[11.5px] text-ink-2">{pct === null ? '—' : `${partial ? '≥' : ''}${fmt(pct)}%`}</span>
              </div>
              <div className="mt-1.5 flex items-center justify-between gap-3 text-[10.5px] text-ink-3">
                <span className="flex items-center gap-1.5" data-tip={r.total > 0 ? `${r.known} of ${r.total} logged items report ${r.spec.label}. The others are unknown, not zero.` : 'No logged items to measure coverage against'} tabIndex={0}>
                  <span className="flex gap-[2px]" aria-hidden>
                    {Array.from({ length: Math.min(12, Math.max(r.total, 1)) }, (_, i) => {
                      const filled = r.total > 0 && i < Math.round((r.known / r.total) * Math.min(12, r.total));
                      return <span key={i} className={cx('h-[7px] w-[4px] rounded-[1px]', filled ? 'bg-ok' : 'border border-line-strong')} />;
                    })}
                  </span>
                  <span className="num">
                    {r.total > 0 ? `${r.known}/${r.total}` : '0/0'} report it
                  </span>
                </span>
                <span className="num">{r.reference ? `ref ${fmt(r.reference, r.reference < 10 ? 1 : 0)} ${r.unit}` : 'no reference value'}</span>
              </div>
            </li>
          );
        })}
      </ul>
      <p className="mt-3 border-t border-line pt-3 text-[11.5px] leading-snug text-ink-3">
        References are US FDA Daily Values (2,000 kcal) — informational, not personal targets. A bar is a <span className="num-gte">≥</span> lower bound whenever some logged items don&apos;t report that nutrient; missing values are excluded, never counted as 0.
      </p>
    </div>
  );
}
