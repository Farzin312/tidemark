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
 * Micronutrient coverage. Two facts per nutrient: how much is known to have been eaten (flat bar, against an
 * informational reference) and how many logged items report it at all. Frameless: twelve hairline rows in
 * two columns on the open canvas, using the SVG `.hatch` tile for unknown/partial lower bounds.
 */
export function MicroPanel({ day }: { day: NutritionDayDto }) {
  const rows = rowsFor(day);
  return (
    <div className="@container">
      <ul className="grid grid-cols-1 gap-x-10 @xl:grid-cols-2">
        {rows.map((r, i) => {
          const partial = r.total > 0 && r.known < r.total;
          const pct = r.amount !== null && r.reference ? (r.amount / r.reference) * 100 : null;
          const decimals = r.unit === 'mg' && (r.amount ?? 0) >= 100 ? 0 : r.unit === 'g' ? 1 : (r.amount ?? 0) >= 100 ? 0 : 1;
          const over = r.spec.limit && pct !== null && pct > 100;
          const nearLimit = r.spec.limit && pct !== null && pct > 85 && !over;
          const barColor = over ? 'var(--coral)' : nearLimit ? 'var(--gold-bright)' : 'var(--accent)';
          const swatchTone = over ? 'bg-coral' : nearLimit ? 'bg-gold' : pct !== null && pct >= 100 ? 'bg-ok' : 'bg-accent';
          return (
            <li key={r.spec.label} className="border-b border-line py-3.5">
              <div className="flex items-baseline justify-between gap-3">
                <p className="flex min-w-0 items-center gap-2 text-[13.5px] font-semibold text-ink">
                  <span className={cx('h-2 w-2 shrink-0 rounded-[2px]', pct === null ? 'bg-line-strong' : swatchTone)} aria-hidden />
                  <span className="truncate">{r.spec.label}</span>
                  {r.spec.limit ? (
                    <span className={cx('chip !h-[18px] !px-1.5 !text-[9.5px]', over ? 'chip-coral' : 'chip-attn')}>
                      {over ? 'over limit' : 'limit'}
                    </span>
                  ) : null}
                </p>
                <p className="shrink-0 text-[13.5px] font-medium text-ink">
                  {r.tracked ? (
                    <Num value={r.amount} decimals={decimals} unit={r.unit} partial={partial ? { known: r.known, total: r.total } : null} unknownTip={r.total === 0 ? 'No logged item reports this' : undefined} />
                  ) : (
                    <Num value={null} unknownTip="Not tracked on this instance" />
                  )}
                </p>
              </div>
              <div className="mt-2 flex items-center gap-3">
                <div
                  className={cx('relative h-[7px] flex-1 overflow-hidden rounded-[4px]', pct === null ? 'hatch border border-line' : 'bg-sunken')}
                  role="img"
                  aria-label={pct === null ? `${r.spec.label}: unknown` : `${r.spec.label}: ${Math.round(pct)} percent of reference${partial ? ', lower bound' : ''}`}
                >
                  {pct !== null ? (
                    <>
                      <div
                        className="h-full w-full origin-left rounded-[4px] transition-transform duration-700 ease-out"
                        style={{ transform: `scaleX(${(Math.min(100, Math.max(0, pct)) / 100).toFixed(4)})`, background: barColor }}
                      />
                      {partial && pct < 100 ? (
                        <div
                          className="hatch absolute top-0 h-full w-5 border-l border-bg"
                          style={{ left: `${Math.min(95, pct)}%` }}
                          aria-hidden
                        />
                      ) : null}
                    </>
                  ) : null}
                </div>
                <span className={cx('num w-[48px] shrink-0 text-right text-[11.5px] font-medium', over ? 'text-coral-ink' : nearLimit ? 'text-gold-ink' : 'text-ink-2')}>
                  {pct === null ? '—' : `${partial ? '≥' : ''}${fmt(pct)}%`}
                </span>
              </div>
              <p className="mt-1.5 flex items-center justify-between gap-3 text-[11px] text-ink-3">
                <span className="num" data-tip={r.total > 0 ? `${r.known} of ${r.total} items report this` : 'Nothing logged yet'} data-tip-align={i % 2 === 0 ? 'left' : undefined} tabIndex={0}>
                  {r.total > 0 ? `${r.known}/${r.total} items` : '—'}
                </span>
                <span className="num">{r.reference ? `DV ${fmt(r.reference, r.reference < 10 ? 1 : 0)} ${r.unit}` : 'No DV'}</span>
              </p>
            </li>
          );
        })}
      </ul>
      <p className="pt-3 text-[11.5px] leading-snug text-ink-3">% of US FDA Daily Value (informational). Hatched segments mark missing item reports; missing data is excluded, never treated as 0.</p>
    </div>
  );
}
