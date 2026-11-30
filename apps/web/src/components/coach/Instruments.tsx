'use client';

import { Loader2, Search } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { NUTRIENT_REGISTRY, type NutrientCode } from '@cadence/domain';
import { api, type FoodSearchResult } from '../../lib/client/api';
import { fmt, fmtTrim, localDate, titleCase, toNumber } from '../../lib/client/format';
import { useApi } from '../../lib/client/hooks';
import { macrosFor, type MacroLine } from '../../lib/client/staging';
import { BARS, loadPlates, warmupRamp, type BarKind } from '../../lib/client/training-math';
import { Delta, Num } from '../ui/Num';
import { cx, LoadError, Meter, Segmented, Skeleton } from '../ui/kit';
import { PrepSplit } from '../nutrition/PrepSplit';
import type { InstrumentKind } from './CoachProvider';
import { Deterministic, Frame } from './InstrumentFrame';
import { Finisher, WeekRecap } from './Playful';

/**
 * Deterministic coach instruments. Each one is plain arithmetic over the user's own records —
 * no model is involved, so they work with no AI key and say exactly what they computed.
 */

export function Instrument({ tool, seed }: { tool: InstrumentKind; seed: string }) {
  switch (tool) {
    case 'macro_gap':
      return <MacroGap seed={seed} />;
    case 'yield_check':
      return <YieldCheck />;
    case 'micro_audit':
      return <MicroAudit />;
    case 'warmup_ramp':
      return <WarmupRamp seed={seed} />;
    case 'overload':
      return <Overload />;
    case 'cycle_insight':
      return <CycleInsight />;
    case 'tdee_math':
      return <TdeeMath />;
    case 'spike_filter':
      return <SpikeFilter />;
    case 'finisher':
      return <Finisher seed={seed} />;
    case 'week_recap':
      return <WeekRecap seed={seed} />;
    case 'prep_split':
      return (
        <Frame kicker="Meal Prep" title="Split a batch across the week">
          <PrepSplit startDate={localDate()} />
        </Frame>
      );
  }
}

// ─────────────────────────────────────────────────────────────── Nutritionist

const DEFAULT_QUERIES = 'chicken breast, greek yogurt, egg white, tuna, tofu, lentils';

/** "45g protein under 420 kcal": how many grams of each candidate hit the protein, and at what energy. */
function MacroGap({ seed }: { seed: string }) {
  const today = useApi('today-coach', (signal) => api.today(localDate(), signal));
  const seedProtein = /(\d+(?:\.\d+)?)\s*g\s*(?:of\s+)?protein/i.exec(seed)?.[1];
  const seedKcal = /(?:under|below|max|<|≤)\s*(\d+)\s*k?cal/i.exec(seed)?.[1];
  const [protein, setProtein] = useState<number | null>(seedProtein ? Number(seedProtein) : null);
  const [cap, setCap] = useState<number | null>(seedKcal ? Number(seedKcal) : null);
  const [queries, setQueries] = useState(DEFAULT_QUERIES);
  const [rows, setRows] = useState<FoodSearchResult[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);

  const remaining = today.data?.nutrition.remaining ?? null;
  const targetProtein = protein ?? (remaining?.protein_g != null ? Math.max(0, Math.round(remaining.protein_g)) : null);
  const kcalCap = cap ?? (remaining?.energy_kcal != null ? Math.max(0, Math.round(remaining.energy_kcal)) : null);

  const run = async () => {
    setBusy(true);
    setFailed(null);
    try {
      const terms = queries.split(',').map((q) => q.trim()).filter(Boolean).slice(0, 8);
      const batches = await Promise.all(terms.map((q) => api.foods.search({ query: q, limit: 2 })));
      const seen = new Set<string>();
      setRows(batches.flat().filter((f) => (seen.has(f.food_id) ? false : (seen.add(f.food_id), true))));
    } catch (error) {
      setFailed(error);
    } finally {
      setBusy(false);
    }
  };

  const ranked = useMemo(() => {
    if (!rows || targetProtein === null) return [];
    return rows
      .map((food) => {
        const p = food.per_100g.protein_g;
        const grams = p !== null && p > 0 ? (targetProtein / p) * 100 : null;
        const macros = macrosFor(food.per_100g as MacroLine, grams);
        return { food, grams, kcal: macros.energy_kcal, fits: macros.energy_kcal !== null && kcalCap !== null ? macros.energy_kcal <= kcalCap : null };
      })
      .sort((a, b) => (a.kcal ?? Infinity) - (b.kcal ?? Infinity));
  }, [rows, targetProtein, kcalCap]);

  return (
    <Frame kicker="Nutritionist" title="Macro gap finder">
      <div className="grid grid-cols-2 gap-2">
        <label>
          <span className="label">Protein to hit (g)</span>
          <input className="input input-sm input-num" inputMode="decimal" placeholder={targetProtein !== null ? String(targetProtein) : '—'} defaultValue={seedProtein ?? ''} onChange={(e) => setProtein(toNumber(e.target.value))} />
        </label>
        <label>
          <span className="label">Energy ceiling (kcal)</span>
          <input className="input input-sm input-num" inputMode="numeric" placeholder={kcalCap !== null ? String(kcalCap) : '—'} defaultValue={seedKcal ?? ''} onChange={(e) => setCap(toNumber(e.target.value))} />
        </label>
      </div>
      <p className="mt-1.5 text-[11.5px] text-ink-3">
        {today.data ? 'Blank fields use what is left today: ' : 'Blank fields use what is left today once it loads. '}
        {today.data ? (
          <>
            <Num value={remaining?.protein_g ?? null} decimals={0} unit="g protein" unknownTip="No protein target or unknown protein in today's log" /> ·{' '}
            <Num value={remaining?.energy_kcal ?? null} unit="kcal" unknownTip="No energy target set" />
          </>
        ) : null}
      </p>
      <label className="mt-2 block">
        <span className="label">Search these foods (comma-separated)</span>
        <input className="input input-sm" value={queries} onChange={(e) => setQueries(e.target.value)} />
      </label>
      <button type="button" className="btn btn-ink btn-sm mt-2.5" disabled={busy || targetProtein === null} onClick={() => void run()}>
        {busy ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />} Find what fits
      </button>
      {failed ? (
        <div className="mt-3">
          <LoadError error={failed} what="the food database" compact />
        </div>
      ) : null}
      {rows ? (
        ranked.length === 0 ? (
          <p className="mt-3 text-[13px] text-ink-3">No matches for those search terms.</p>
        ) : (
          <ul className="mt-3 divide-y divide-line border-y border-line">
            {ranked.map(({ food, grams, kcal, fits }) => (
              <li key={food.food_id} className="flex items-center gap-3 py-2">
                <span className={cx('h-2 w-2 shrink-0 rounded-full', fits === true ? 'bg-ok' : fits === false ? 'border border-ink-3' : 'hatch')} aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium text-ink">{food.name}</p>
                  <p className="text-[11.5px] text-ink-3">
                    {food.preparation_state.replace('_', ' ')} · <Num value={food.per_100g.protein_g} decimals={1} unit="g P / 100 g" />
                  </p>
                </div>
                <div className="text-right text-[13px]">
                  <p className="font-semibold text-ink">
                    <Num value={grams} unit="g" unknownTip="Protein per 100 g is unknown or zero for this food" />
                  </p>
                  <p className={cx('text-[11.5px]', fits === false ? 'text-attn' : 'text-ink-3')}>
                    <Num value={kcal} unit="kcal" /> {fits === true ? '· fits' : fits === false ? '· over' : ''}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )
      ) : null}
      <Deterministic />
    </Frame>
  );
}

function YieldCheck() {
  const [raw, setRaw] = useState<number | null>(200);
  const [cooked, setCooked] = useState<number | null>(150);
  const [portion, setPortion] = useState<number | null>(120);
  const ok = raw !== null && cooked !== null && raw > 0 && cooked > 0;
  const yieldPct = ok ? (cooked / raw) * 100 : null;
  const loss = ok ? ((raw - cooked) / raw) * 100 : null;
  const rawEquivalent = ok && portion !== null ? portion / (cooked / raw) : null;
  return (
    <Frame kicker="Nutritionist" title="Cooked ↔ raw yield check">
      <div className="grid grid-cols-3 gap-2">
        {(
          [
            ['Raw weight (g)', raw, setRaw],
            ['Cooked weight (g)', cooked, setCooked],
            ['Your cooked portion (g)', portion, setPortion],
          ] as const
        ).map(([label, value, set]) => (
          <label key={label}>
            <span className="label">{label}</span>
            <input className="input input-sm input-num" inputMode="decimal" defaultValue={value ?? ''} onChange={(e) => set(toNumber(e.target.value))} />
          </label>
        ))}
      </div>
      <dl className="mt-3 divide-y divide-line border-y border-line text-[13px]">
        <Row label="Yield (cooked ÷ raw)" value={<Num value={yieldPct} decimals={1} unit="%" unknownTip="Enter both weights" />} />
        <Row label={loss !== null && loss < 0 ? 'Water absorbed' : 'Moisture lost'} value={<Num value={loss === null ? null : Math.abs(loss)} decimals={1} unit="%" unknownTip="Enter both weights" />} />
        <Row label="Raw equivalent of your portion" value={<Num value={rawEquivalent} decimals={0} unit="g" unknownTip="Enter all three weights" />} />
      </dl>
      <p className="mt-2 text-[12px] leading-snug text-ink-2">
        Log a cooked portion against a <em>cooked</em> food record, or its raw equivalent against a <em>raw</em> one. Mixing the two is the classic 2–3× energy error.
      </p>
      <Deterministic />
    </Frame>
  );
}

function Row({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <dt className="text-ink-3">{label}</dt>
      <dd className="font-semibold text-ink">{value}</dd>
    </div>
  );
}

function MicroAudit() {
  const day = useApi('nutrition-audit', (signal) => api.nutrition.day(localDate(), signal));
  if (day.initial) return <Skeleton className="h-32 w-full" />;
  if (day.error && !day.data) return <LoadError error={day.error} what="today's micronutrients" onRetry={day.reload} compact />;
  const list = (day.data?.micronutrients ?? []).map((m) => {
    const def = NUTRIENT_REGISTRY[m.code as NutrientCode] as (typeof NUTRIENT_REGISTRY)[NutrientCode] | undefined;
    const rdi = def?.referenceDailyIntake ?? null;
    return { ...m, pct: m.amount !== null && rdi ? (m.amount / rdi) * 100 : null, total: m.known_count + m.unknown_count };
  });
  const unknown = list.filter((m) => m.amount === null);
  const lows = list.filter((m) => m.pct !== null).sort((a, b) => (a.pct ?? 0) - (b.pct ?? 0)).slice(0, 5);
  return (
    <Frame kicker="Nutritionist" title="Micronutrient audit · today">
      {list.length === 0 ? (
        <p className="text-[13px] text-ink-3">Nothing logged today yet, so there is nothing to audit.</p>
      ) : (
        <>
          <p className="eyebrow">Lowest coverage so far</p>
          <ul className="mt-1.5 space-y-2">
            {lows.map((m) => (
              <li key={m.code}>
                <div className="flex items-baseline justify-between text-[13px]">
                  <span className="text-ink">{titleCase(m.code)}</span>
                  <span className="text-ink-2">
                    <Num value={m.amount} decimals={1} unit={m.unit} partial={{ known: m.known_count, total: m.total }} /> ·{' '}
                    <Num value={m.pct} decimals={0} unit="% DV" />
                  </span>
                </div>
                <div className="mt-1">
                  <Meter value={m.pct} max={100} tone="ink" label={`${m.code} percent of daily value`} />
                </div>
              </li>
            ))}
          </ul>
          <p className="eyebrow mt-3">Unknown — not counted as zero</p>
          <p className="mt-1 text-[12.5px] text-ink-2">
            {unknown.length === 0 ? 'Every tracked micronutrient has at least one reporting food today.' : unknown.map((m) => titleCase(m.code)).join(' · ')}
          </p>
        </>
      )}
      <Deterministic />
    </Frame>
  );
}

// ─────────────────────────────────────────────────────────────── Strength Coach

function WarmupRamp({ seed }: { seed: string }) {
  const seedLoad = /(\d+(?:\.\d+)?)\s*(kg|lb)?/i.exec(seed);
  const [top, setTop] = useState<number | null>(seedLoad ? Number(seedLoad[1]) : 100);
  const [unit, setUnit] = useState<'kg' | 'lb'>(seedLoad?.[2]?.toLowerCase() === 'lb' ? 'lb' : 'kg');
  const [bar, setBar] = useState<BarKind>('20kg');
  const step = unit === 'kg' ? 2.5 : 5;
  const floor = unit === 'kg' ? BARS[bar].kg : Math.round(BARS[bar].kg / 0.45359237);
  const stages = top !== null && top > 0 ? warmupRamp(top, unit, step, floor) : [];
  return (
    <Frame kicker="Strength Coach" title="Warm-up ramp">
      <div className="flex flex-wrap items-end gap-2">
        <label>
          <span className="label">Top set</span>
          <input className="input input-sm input-num !w-[90px]" inputMode="decimal" defaultValue={top ?? ''} onChange={(e) => setTop(toNumber(e.target.value))} />
        </label>
        <Segmented label="Unit" value={unit} onChange={setUnit} size="sm" options={[{ value: 'kg', label: 'kg' }, { value: 'lb', label: 'lb' }]} />
        <Segmented label="Bar" value={bar} onChange={setBar} size="sm" options={(Object.keys(BARS) as BarKind[]).map((b) => ({ value: b, label: BARS[b].label }))} />
      </div>
      <ol className="mt-3 divide-y divide-line border-y border-line">
        {stages.map((s, i) => {
          const kg = unit === 'kg' ? s.load : s.load * 0.45359237;
          const plates = loadPlates(kg, bar);
          return (
            <li key={i} className="flex items-center gap-3 py-2">
              <span className="num w-9 text-[11.5px] text-ink-3">{[50, 70, 85][i]}%</span>
              <span className="num text-[15px] font-semibold text-ink">
                {fmtTrim(s.load)} {unit} × {s.reps}
              </span>
              <span className="ml-auto text-right text-[11.5px] text-ink-3">
                {plates.perSide.length === 0 ? 'empty bar' : `${plates.perSide.map((p) => fmtTrim(p.kg)).join(' + ')} kg / side`}
              </span>
            </li>
          );
        })}
        {top !== null && top > 0 ? (
          <li className="flex items-center gap-3 py-2">
            <span className="num w-9 text-[11.5px] text-accent-ink">top</span>
            <span className="num text-[15px] font-semibold text-ink">
              {fmtTrim(top)} {unit}
            </span>
          </li>
        ) : null}
      </ol>
      <p className="mt-2 text-[12px] text-ink-2">50 % × 5, 70 % × 3, 85 % × 1, rounded to the nearest {step} {unit} and never below the bar.</p>
      <Deterministic />
    </Frame>
  );
}

function Overload() {
  const t = useApi('training-overview', (signal) => api.training.overview(signal));
  if (t.initial) return <Skeleton className="h-32 w-full" />;
  if (t.error && !t.data) return <LoadError error={t.error} what="your training history" onRetry={t.reload} compact />;
  const best = (t.data?.personal_records ?? []).filter((p) => p.flag === 'load' || p.flag === 'e1rm');
  const byExercise = new Map<string, { name: string; load: number | null; e1rm: number | null; on: string }>();
  for (const pr of best) {
    const cur = byExercise.get(pr.exercise_id) ?? { name: pr.exercise_name, load: null, e1rm: null, on: pr.achieved_on };
    if (pr.flag === 'load') cur.load = pr.value;
    else cur.e1rm = pr.value;
    byExercise.set(pr.exercise_id, cur);
  }
  const rows = [...byExercise.values()].slice(0, 6);
  return (
    <Frame kicker="Strength Coach" title="Next overload step">
      {rows.length === 0 ? (
        <p className="text-[13px] text-ink-3">No personal records yet. Log a few sessions and the next step appears here.</p>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {rows.map((r) => (
            <li key={r.name} className="flex items-center gap-3 py-2 text-[13px]">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-ink">{r.name}</p>
                <p className="text-[11.5px] text-ink-3">
                  best <Num value={r.load} decimals={1} unit="kg" unknownTip="No load PR recorded" /> · e1RM <Num value={r.e1rm} decimals={1} unit="kg" estimated={r.e1rm !== null} why="Epley estimate" />
                </p>
              </div>
              <div className="text-right">
                <p className="eyebrow !text-[10px]">try next</p>
                <p className="font-semibold text-accent-ink">
                  <Num value={r.load !== null ? r.load + 2.5 : null} decimals={1} unit="kg" unknownTip="Needs a load PR first" />
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-[12px] leading-snug text-ink-2">
        Rule shown: double progression — once every working set reaches the top of its rep range, add the smallest plate pair (+2.5 kg). It is a rule of thumb, not a prescription.
      </p>
      <Deterministic />
    </Frame>
  );
}

function CycleInsight() {
  const t = useApi('training-overview', (signal) => api.training.overview(signal));
  if (t.initial) return <Skeleton className="h-28 w-full" />;
  if (t.error && !t.data) return <LoadError error={t.error} what="your rotation" onRetry={t.reload} compact />;
  const tpl = t.data?.template ?? null;
  const muscles = Object.entries(t.data?.weekly_sets_by_muscle ?? {}).sort((a, b) => b[1] - a[1]);
  return (
    <Frame kicker="Strength Coach" title="Rotating cycle insight">
      {tpl ? (
        <dl className="divide-y divide-line border-y border-line text-[13px]">
          <Row label="Template" value={tpl.name} />
          <Row label="Position" value={<span className="num">{`Day ${tpl.next_cycle_position} of ${tpl.cycle_length} · cycle ${tpl.cycle_number}`}</span>} />
          <Row label="Next up" value={tpl.days.find((d) => d.cycle_position === tpl.next_cycle_position)?.name ?? '—'} />
          <Row label="Advances by" value={tpl.drift_policy === 'sequence_preserving' ? 'sequence — a skipped day never skips a session' : tpl.drift_policy.replace(/_/g, ' ')} />
          <Row
            label="Sessions, last 7 days"
            value={
              <span className="num">
                {t.data?.sessions_last_7d ?? 0}
                {t.data?.sessions_target_per_week ? ` / ${t.data.sessions_target_per_week}` : ''}
              </span>
            }
          />
        </dl>
      ) : (
        <p className="text-[13px] text-ink-3">No rotation is set up yet. Create one on the Training screen.</p>
      )}
      {muscles.length > 0 ? (
        <p className="mt-2.5 text-[12.5px] text-ink-2">
          Most sets this week: <strong className="font-semibold text-ink">{titleCase(muscles[0]![0])}</strong> (<span className="num">{muscles[0]![1]}</span>). Fewest:{' '}
          <strong className="font-semibold text-ink">{titleCase(muscles[muscles.length - 1]![0])}</strong> (<span className="num">{muscles[muscles.length - 1]![1]}</span>).
        </p>
      ) : null}
      <Deterministic />
    </Frame>
  );
}

// ─────────────────────────────────────────────────────────────── TDEE Analyst

function TdeeMath() {
  const p = useApi('progress-30', (signal) => api.progress.overview(30, signal));
  if (p.initial) return <Skeleton className="h-32 w-full" />;
  if (p.error && !p.data) return <LoadError error={p.error} what="your expenditure estimate" onRetry={p.reload} compact />;
  const tdee = p.data?.tdee ?? null;
  return (
    <Frame kicker="TDEE Analyst" title="Show your math">
      {tdee ? (
        <>
          <p className="text-[30px] font-semibold leading-none text-ink">
            <Num value={tdee.estimate_kcal} unit="kcal / day" estimated why="Adaptive estimate from your own intake and weight trend" />
          </p>
          <p className="mt-1.5 text-[12px] text-ink-3">
            {tdee.method === 'cold_start_mifflin' ? 'Formula prior (Mifflin-St Jeor) — still adapting.' : tdee.method === 'blended' ? 'Blend of the formula prior and your data.' : 'Energy balance from your own logs.'}
            {tdee.ci95_low !== undefined && tdee.ci95_high !== undefined ? (
              <>
                {' '}
                95 % interval <span className="num">{fmt(tdee.ci95_low)}–{fmt(tdee.ci95_high)}</span>.
              </>
            ) : null}
          </p>
          {tdee.math && tdee.math.length > 0 ? (
            <ol className="num mt-3 space-y-1.5 rounded-xl bg-surface px-3 py-2.5 text-[11.5px] leading-relaxed text-ink-2">
              {tdee.math.map((line, i) => (
                <li key={i} className="flex gap-2">
                  <span className="text-ink-3">{String(i + 1).padStart(2, '0')}</span>
                  <span>{line}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="mt-3 text-[12.5px] text-ink-3">The server did not attach step-by-step math to this estimate.</p>
          )}
        </>
      ) : (
        <p className="text-[13px] text-ink-3">No expenditure estimate yet. It needs weigh-ins and a run of complete intake days.</p>
      )}
      <p className="mt-2 text-[11.5px] text-ink-3">An estimate from your own logs — not a measurement, and not medical advice.</p>
    </Frame>
  );
}

/** Sodium / glycogen spike vs tissue: how large an energy surplus the scale jump would imply if it were fat. */
function SpikeFilter() {
  const p = useApi('progress-30', (signal) => api.progress.overview(30, signal));
  if (p.initial) return <Skeleton className="h-28 w-full" />;
  if (p.error && !p.data) return <LoadError error={p.error} what="your weight trend" onRetry={p.reload} compact />;
  const w = p.data?.weight;
  const latest = w?.observations[w.observations.length - 1] ?? null;
  const trendPoint = latest ? (w?.trend.find((t) => t.date === latest.local_date) ?? w?.trend[w.trend.length - 1] ?? null) : null;
  const kgFactor = w?.unit === 'lb' ? 0.45359237 : 1;
  const gap = latest && trendPoint ? latest.value - trendPoint.value : null;
  const impliedKcal = gap !== null ? gap * kgFactor * 7700 : null;
  const half = trendPoint && trendPoint.ci95_high !== null && trendPoint.ci95_low !== null ? (trendPoint.ci95_high - trendPoint.ci95_low) / 2 : null;
  const outside = gap !== null && half !== null ? Math.abs(gap) > half : null;
  return (
    <Frame kicker="TDEE Analyst" title="Scale spike or real change?">
      {latest && trendPoint ? (
        <>
          <dl className="divide-y divide-line border-y border-line text-[13px]">
            <Row label={`Scale · ${latest.local_date}`} value={<Num value={latest.value} decimals={1} unit={w?.unit} />} />
            <Row label="Trend (Kalman)" value={<Num value={trendPoint.value} decimals={2} unit={w?.unit} estimated why="Filtered estimate of true weight" />} />
            <Row label="Scale − trend" value={<Delta value={gap} decimals={2} unit={w?.unit} />} />
            <Row label="If that were tissue, the surplus needed" value={<Num value={impliedKcal === null ? null : Math.abs(impliedKcal)} unit="kcal" estimated why="gap × 7,700 kcal/kg (approximation)" />} />
          </dl>
          <p className="mt-2.5 text-[13px] leading-snug text-ink">
            {outside === true
              ? `This reading sits outside the trend's 95 % band. A one-day swing this size is almost always water, sodium, glycogen or gut content — the trend moves only a little, and your expenditure estimate is not changed by it.`
              : outside === false
                ? 'This reading is inside the trend band — ordinary day-to-day noise.'
                : 'No confidence band was returned for this point, so the reading is shown against the trend line only.'}
          </p>
        </>
      ) : (
        <p className="text-[13px] text-ink-3">Not enough weigh-ins to compare a reading against a trend yet.</p>
      )}
      <Deterministic />
    </Frame>
  );
}
