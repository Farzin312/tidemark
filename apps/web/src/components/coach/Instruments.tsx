'use client';

import { Check, HelpCircle, Loader2, Minus, Search } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { NUTRIENT_REGISTRY, type NutrientCode } from '@cadence/domain';
import { api, type FoodSearchResult } from '../../lib/client/api';
import { fmt, fmtTrim, localDate, titleCase, toNumber } from '../../lib/client/format';
import { useApi } from '../../lib/client/hooks';
import { macrosFor, type MacroLine } from '../../lib/client/staging';
import {
  displayToKcal, displayToKg, energyValue, formatEnergy, formatWeight, kcalToDisplay, kgToDisplay,
  loadIncrements, loadValue, useUnits, weightDeltaUnit, weightDeltaValue, type Units,
} from '../../lib/client/units';
import { BARS, defaultBar, loadPlates, warmupRamp, type BarKind } from '../../lib/client/training-math';
import { Delta, Num } from '../ui/Num';
import { cx, LoadError, Meter, Segmented, Skeleton } from '../ui/kit';
import { PrepSplit } from '../nutrition/PrepSplit';
import type { InstrumentKind } from './CoachProvider';
import { Frame } from './InstrumentFrame';
import { Finisher, WeekRecap } from './Playful';

/**
 * Local coach instruments. Each one is plain arithmetic over the user's own records — no model is involved,
 * so they work with no AI key.
 */

export function Instrument({ tool, seed }: { tool: InstrumentKind; seed: string }) {
  const units = useUnits();
  if (!units.ready) return <Skeleton className="h-24 w-full" />;
  switch (tool) {
    case 'macro_gap':
      return <MacroGap seed={seed} />;
    case 'yield_check':
      return <YieldCheck />;
    case 'micro_audit':
      return <MicroAudit />;
    case 'warmup_ramp':
      return <WarmupRamp key={units.load_unit} seed={seed} />;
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
        <Frame title="Split a batch">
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
  const units = useUnits();
  const seedProtein = /(\d+(?:\.\d+)?)\s*g\s*(?:of\s+)?protein/i.exec(seed)?.[1];
  const energySeed = /(?:under|below|max|<|≤)\s*([\d,]+)\s*(k?cal|kj)/i.exec(seed);
  const seedKcal = energySeed ? displayToKcal(Number(energySeed[1]!.replaceAll(',', '')), energySeed[2]!.toLowerCase() === 'kj' ? 'kJ' : 'kcal') : null;
  const [protein, setProtein] = useState<number | null>(seedProtein ? Number(seedProtein) : null);
  const [cap, setCap] = useState<number | null>(seedKcal);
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
    <Frame title="Macro gap finder">
      <div className="grid grid-cols-2 gap-2">
        <label>
          <span className="label">Protein (g)</span>
          <input className="input input-sm input-num" inputMode="decimal" placeholder={targetProtein !== null ? String(targetProtein) : '—'} defaultValue={seedProtein ?? ''} onChange={(e) => setProtein(toNumber(e.target.value))} />
        </label>
        <label>
          <span className="label">Max {units.energy_unit}</span>
          <input className="input input-sm input-num" inputMode="numeric" placeholder={kcalCap !== null ? String(Math.round(kcalToDisplay(kcalCap, units.energy_unit))) : '—'} value={cap === null ? '' : Math.round(kcalToDisplay(cap, units.energy_unit))} onChange={(e) => {
            const value = toNumber(e.target.value);
            setCap(value === null ? null : displayToKcal(value, units.energy_unit));
          }} />
        </label>
      </div>
      {today.data ? (
        <p className="mt-1.5 text-[11.5px] text-ink-3">
          Left today: <Num value={remaining?.protein_g ?? null} decimals={0} unit="g P" unknownTip="No protein target" /> · <Num value={energyValue(remaining?.energy_kcal, units)} unit={units.energy_unit} unknownTip="No energy target" />
        </p>
      ) : null}
      <label className="mt-2 block">
        <span className="label">Foods</span>
        <input className="input input-sm" value={queries} onChange={(e) => setQueries(e.target.value)} />
      </label>
      <button type="button" className="btn btn-ink btn-sm mt-2.5" disabled={busy || targetProtein === null} onClick={() => void run()}>
        {busy ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />} Find
      </button>
      {failed ? (
        <div className="mt-3">
          <LoadError error={failed} what="the food database" compact />
        </div>
      ) : null}
      {rows ? (
        ranked.length === 0 ? (
          <p className="mt-3 text-[13px] text-ink-3">No matches.</p>
        ) : (
          <ul className="mt-3 divide-y divide-line border-y border-line">
            {ranked.map(({ food, grams, kcal, fits }) => (
              <li key={food.food_id} className="flex items-center gap-3 py-2">
                {fits === true ? (
                  <Check size={15} strokeWidth={2.4} className="shrink-0 text-ok" aria-label="Fits your remaining energy" />
                ) : fits === false ? (
                  <Minus size={15} strokeWidth={2.4} className="shrink-0 text-attn" aria-label="Goes over your remaining energy" />
                ) : (
                  <HelpCircle size={15} strokeWidth={2} className="shrink-0 text-ink-3" aria-label="Fit unknown" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium text-ink">{food.name}</p>
                  <p className="text-[11.5px] text-ink-3">
                    {food.preparation_state.replace('_', ' ')} · <Num value={food.per_100g.protein_g} decimals={1} unit="g P / 100 g" />
                  </p>
                </div>
                <div className="text-right text-[13px]">
                  <p className="font-semibold text-ink">
                    <Num value={grams} unit="g" unknownTip="Protein not reported" />
                  </p>
                  <p className={cx('text-[11.5px]', fits === false ? 'text-attn' : 'text-ink-3')}>
                    <Num value={energyValue(kcal, units)} unit={units.energy_unit} /> {fits === true ? '· fits' : fits === false ? '· over' : ''}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )
      ) : null}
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
    <Frame title="Cooked ↔ raw yield">
      <div className="grid grid-cols-3 gap-2">
        {(
          [
            ['Raw (g)', raw, setRaw],
            ['Cooked (g)', cooked, setCooked],
            ['Portion (g)', portion, setPortion],
          ] as const
        ).map(([label, value, set]) => (
          <label key={label}>
            <span className="label">{label}</span>
            <input className="input input-sm input-num" inputMode="decimal" defaultValue={value ?? ''} onChange={(e) => set(toNumber(e.target.value))} />
          </label>
        ))}
      </div>
      <dl className="mt-3 divide-y divide-line border-y border-line text-[13px]">
        <Row label="Yield" value={<Num value={yieldPct} decimals={1} unit="%" unknownTip="Enter both weights" />} />
        <Row label={loss !== null && loss < 0 ? 'Water absorbed' : 'Moisture lost'} value={<Num value={loss === null ? null : Math.abs(loss)} decimals={1} unit="%" unknownTip="Enter both weights" />} />
        <Row label="Portion, raw equivalent" value={<Num value={rawEquivalent} decimals={0} unit="g" unknownTip="Enter all three weights" />} />
      </dl>
    </Frame>
  );
}

function Row({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <dt className="min-w-0 text-ink-3">{label}</dt>
      <dd className="text-right font-semibold text-ink">{value}</dd>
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
    <Frame title="Micronutrients today">
      {list.length === 0 ? (
        <p className="text-[13px] text-ink-3">Nothing logged today.</p>
      ) : (
        <>
          <p className="eyebrow">Lowest so far</p>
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
          {unknown.length > 0 ? (
            <>
              <p className="eyebrow mt-3">Not reported</p>
              <p className="mt-1 text-[12.5px] text-ink-2">{unknown.map((m) => titleCase(m.code)).join(' · ')}</p>
            </>
          ) : null}
        </>
      )}
    </Frame>
  );
}

// ─────────────────────────────────────────────────────────────── Strength Coach

function WarmupRamp({ seed }: { seed: string }) {
  const units = useUnits();
  const [unit, setUnit] = useState(units.load_unit);
  const seedLoad = /(\d+(?:\.\d+)?)\s*(kg|lb)?/i.exec(seed);
  const initial = seedLoad
    ? kgToDisplay(displayToKg(Number(seedLoad[1]), seedLoad[2]?.toLowerCase() === 'lb' ? 'lb' : seedLoad[2] ? 'kg' : unit), unit)
    : unit === 'lb' ? 225 : 100;
  const [top, setTop] = useState<number | null>(Number(initial.toFixed(2)));
  const [bar, setBar] = useState<BarKind>(() => defaultBar(unit));
  const step = loadIncrements(unit).small;
  const floor = kgToDisplay(BARS[bar].kg, unit);
  const stages = top !== null && top > 0 ? warmupRamp(top, unit, step, floor) : [];
  return (
    <Frame title="Warm-up ramp">
      <div className="flex flex-wrap items-end gap-2">
        <label>
          <span className="label">Top set ({unit})</span>
          <input className="input input-sm input-num !w-[90px]" inputMode="decimal" value={top ?? ''} onChange={(e) => setTop(toNumber(e.target.value))} />
        </label>
        <Segmented label="Unit" value={unit} size="sm" options={[{ value: 'kg', label: 'kg' }, { value: 'lb', label: 'lb' }]} onChange={(next) => {
          if (top !== null) setTop(Number(kgToDisplay(displayToKg(top, unit), next).toFixed(2)));
          setUnit(next);
          setBar(defaultBar(next));
        }} />
        <Segmented label="Bar" value={bar} onChange={setBar} size="sm" options={(Object.keys(BARS) as BarKind[]).map((b) => ({ value: b, label: BARS[b].label }))} />
      </div>
      <ol className="mt-3 divide-y divide-line border-y border-line">
        {stages.map((s, i) => {
          const kg = displayToKg(s.load, unit);
          const plates = loadPlates(kg, bar, unit);
          return (
            <li key={i} className="flex items-center gap-3 py-2">
              <span className="num w-9 text-[11.5px] text-ink-3">{[50, 70, 85][i]}%</span>
              <span className="num text-[15px] font-semibold text-ink">
                {fmtTrim(s.load)} {unit} × {s.reps}
              </span>
              <span className="num ml-auto min-w-0 text-right text-[11.5px] text-ink-3">
                {plates.perSide.length === 0 ? 'bar' : `${plates.perSide.map((p) => fmtTrim(p.value)).join(' + ')} / side`}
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
    </Frame>
  );
}

function Overload() {
  const units = useUnits();
  const { small: step, unit } = loadIncrements(units.load_unit);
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
    <Frame title={`Double progression (+${step} ${unit})`}>
      {rows.length === 0 ? (
        <p className="text-[13px] text-ink-3">No personal records yet.</p>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {rows.map((r) => (
            <li key={r.name} className="flex items-center gap-3 py-2 text-[13px]">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-ink">{r.name}</p>
                <p className="text-[11.5px] text-ink-3">
                  best <Num value={loadValue(r.load, units)} decimals={1} unit={unit} unknownTip="No load PR recorded" /> · e1RM <Num value={loadValue(r.e1rm, units)} decimals={1} unit={unit} estimated={r.e1rm !== null} why="Epley estimate" />
                </p>
              </div>
              <div className="text-right">
                <p className="eyebrow !text-[10px]">next</p>
                <p className="font-semibold text-accent-ink">
                  <Num value={r.load !== null ? kgToDisplay(r.load, unit) + step : null} decimals={1} unit={unit} unknownTip="Needs a load PR first" />
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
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
    <Frame title="Rotation">
      {tpl ? (
        <dl className="divide-y divide-line border-y border-line text-[13px]">
          <Row label="Template" value={tpl.name} />
          <Row label="Position" value={<span className="num">{`Day ${tpl.next_cycle_position} of ${tpl.cycle_length} · cycle ${tpl.cycle_number}`}</span>} />
          <Row label="Next up" value={tpl.days.find((d) => d.cycle_position === tpl.next_cycle_position)?.name ?? '—'} />
          <Row label="Advances by" value={tpl.drift_policy === 'sequence_preserving' ? 'Sequence' : titleCase(tpl.drift_policy)} />
          <Row
            label="Sessions · 7 days"
            value={
              <span className="num">
                {t.data?.sessions_last_7d ?? 0}
                {t.data?.sessions_target_per_week ? ` / ${t.data.sessions_target_per_week}` : ''}
              </span>
            }
          />
        </dl>
      ) : (
        <p className="text-[13px] text-ink-3">Set up a rotation in Training.</p>
      )}
      {muscles.length > 0 ? (
        <p className="mt-2.5 text-[12.5px] text-ink-2">
          Most sets: <strong className="font-semibold text-ink">{titleCase(muscles[0]![0])}</strong> <span className="num">{muscles[0]![1]}</span> · Fewest:{' '}
          <strong className="font-semibold text-ink">{titleCase(muscles[muscles.length - 1]![0])}</strong> <span className="num">{muscles[muscles.length - 1]![1]}</span>
        </p>
      ) : null}
    </Frame>
  );
}

// ─────────────────────────────────────────────────────────────── TDEE Analyst

function dailyEnergy(kcal: number | null | undefined, units: Units) {
  return kcal == null ? '—' : `${formatEnergy(kcal, units)}/day`;
}

function TdeeMath() {
  const units = useUnits();
  const p = useApi('progress-30', (signal) => api.progress.overview(30, signal));
  if (p.initial) return <Skeleton className="h-32 w-full" />;
  if (p.error && !p.data) return <LoadError error={p.error} what="your expenditure estimate" onRetry={p.reload} compact />;
  const tdee = p.data?.tdee;
  if (!tdee) return <Frame title="Expenditure math"><p className="text-sm text-ink-3">An estimate needs weigh-ins and complete intake days.</p></Frame>;

  // The overview's current weight rate can include today. Use the rate from the closed TDEE window.
  const priorLine = tdee.math?.find((line) => line.startsWith('Prior: Prior kcal/day'));
  const priorTerms = priorLine?.match(/= ([-+\d.e]+) × ([-+\d.e]+) = ([-+\d.e]+)/i);
  const fallbackLine = tdee.math?.find((line) => line.startsWith('Prior: height/birth year missing'));
  const fallbackKg = fallbackLine?.match(/prior = ([-+\d.e]+) kg/i)?.[1];
  const prior = tdee.prior_kcal ?? (priorTerms ? Number(priorTerms[3]) : fallbackKg ? Number(fallbackKg) * 32 : undefined);
  const intakeLine = tdee.math?.find((line) => line.startsWith('Weighted intake = '));
  const intakeTerms = intakeLine?.match(/= ([-+\d.e]+) kcal \/ ([-+\d.e]+) coverage weight =/i);
  const rateLine = tdee.math?.find((line) => line.startsWith('Filtered weekly rate = '));
  const rateKg = rateLine ? Number.parseFloat(rateLine.slice('Filtered weekly rate = '.length)) : null;
  const rate = weightDeltaValue(rateKg, units);
  const rateUnit = weightDeltaUnit(units);
  const window = tdee.windows?.at(-1);
  const previous = tdee.windows?.at(-2)?.updated_kcal ?? prior;
  const energyPerUnit = formatEnergy(displayToKg(1, rateUnit) * 7700, units);
  const rows = [
    ['Starting prior', dailyEnergy(prior, units)],
    ['14-day weighted intake', dailyEnergy(tdee.mean_intake_kcal, units)],
    ['Trend weight rate', rate === null ? '—' : `${fmt(rate, 2)} ${rateUnit}/wk`],
    ['Blended estimate', `~${dailyEnergy(tdee.estimate_kcal, units)}`],
  ];
  return (
    <Frame title="Expenditure math">
      <table className="w-full border-y border-line text-[13px]" aria-label="Daily expenditure estimate">
        <tbody className="divide-y divide-line">
          {rows.map(([label, value]) => (
            <tr key={label}>
              <th scope="row" className="py-2 pr-3 text-left font-normal text-ink-2">{label}</th>
              <td className="num py-2 text-right font-semibold text-ink">{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <details className="mt-2 text-[13px] text-ink-2">
        <summary className="link-target cursor-pointer font-medium">Show formula details</summary>
        <ol className="list-decimal space-y-2 pl-5">
          <li>{priorTerms
            ? `Resting estimate ${dailyEnergy(Number(priorTerms[1]), units)} × activity factor ${fmtTrim(Number(priorTerms[2]))} ≈ ${dailyEnergy(prior, units)}.`
            : fallbackKg ? `Weight-based prior for ${formatWeight(Number(fallbackKg), units)} ≈ ${dailyEnergy(prior, units)}.`
            : 'The starting prior uses body weight and, when available, height, age and activity level.'}</li>
          {intakeTerms && Number(intakeTerms[2]) > 0 && <li>Weighted intake: {formatEnergy(Number(intakeTerms[1]), units)} ÷ {fmtTrim(Number(intakeTerms[2]))} weighted days ≈ {dailyEnergy(tdee.mean_intake_kcal, units)}.</li>}
          {window ? <>
            <li>The 14-day window closed on {window.end_date}. Only reviewed intake days with at least 70% coverage contribute.</li>
            {window.candidate_kcal != null && rate != null && <li>Candidate ≈ {dailyEnergy(tdee.mean_intake_kcal, units)} − ({fmt(rate, 2)} {rateUnit}/wk ÷ 7) × {energyPerUnit}/{rateUnit} = {dailyEnergy(window.candidate_kcal, units)}.</li>}
            {window.held ? <li>Held the previous estimate. {window.reasons.join('. ')}.</li> :
              <li>Blend 80% of the previous estimate ({dailyEnergy(previous, units)}) with 20% of the candidate ({dailyEnergy(window.candidate_kcal, units)}).</li>}
          </> : <li>{tdee.method === 'cold_start_mifflin' ? 'Using the starting prior until enough reviewed intake days and weigh-ins are available.' : 'Closed-window details are unavailable.'}</li>}
          {tdee.ci95_low != null && tdee.ci95_high != null && <li>95% interval: {formatEnergy(tdee.ci95_low, units)} to {dailyEnergy(tdee.ci95_high, units)}.</li>}
        </ol>
      </details>
    </Frame>
  );
}

/** Sodium / glycogen spike vs tissue: how large an energy surplus the scale jump would imply if it were fat. */
function SpikeFilter() {
  const units = useUnits();
  const p = useApi('progress-30', (signal) => api.progress.overview(30, signal));
  if (p.initial) return <Skeleton className="h-28 w-full" />;
  if (p.error && !p.data) return <LoadError error={p.error} what="your weight trend" onRetry={p.reload} compact />;
  const w = p.data?.weight;
  const latest = w?.observations[w.observations.length - 1] ?? null;
  const trendPoint = latest ? (w?.trend.find((t) => t.date === latest.local_date) ?? w?.trend[w.trend.length - 1] ?? null) : null;
  const sourceUnit = w?.unit === 'lb' ? 'lb' : 'kg';
  const gap = latest && trendPoint ? latest.value - trendPoint.value : null;
  const impliedKcal = gap !== null ? displayToKg(gap, sourceUnit) * 7700 : null;
  const half = trendPoint && trendPoint.ci95_high !== null && trendPoint.ci95_low !== null ? (trendPoint.ci95_high - trendPoint.ci95_low) / 2 : null;
  const outside = gap !== null && half !== null ? Math.abs(gap) > half : null;
  return (
    <Frame title="Spike or real change?">
      {latest && trendPoint ? (
        <>
          <dl className="divide-y divide-line border-y border-line text-[13px]">
            <Row label={`Scale · ${latest.local_date}`} value={<span className="num">{formatWeight(displayToKg(latest.value, sourceUnit), units)}</span>} />
            <Row label="Trend" value={<span className="num">~{formatWeight(displayToKg(trendPoint.value, sourceUnit), units, { decimals: 2 })}</span>} />
            <Row label="Scale − trend" value={<Delta value={gap === null ? null : weightDeltaValue(displayToKg(gap, sourceUnit), units)} decimals={2} unit={weightDeltaUnit(units)} />} />
            <Row label="Surplus if tissue" value={<Num value={impliedKcal === null ? null : energyValue(Math.abs(impliedKcal), units)} unit={units.energy_unit} estimated why="Energy equivalent of the scale-to-trend difference" />} />
          </dl>
          <p className="mt-2.5 text-[13px] leading-snug text-ink">
            {outside === true
              ? 'Outside 95% band — likely water/glycogen swing; trend barely moves.'
              : outside === false
                ? 'Inside the 95% band — ordinary day-to-day noise.'
                : 'No confidence band for this point.'}
          </p>
        </>
      ) : (
        <p className="text-[13px] text-ink-3">Not enough weigh-ins yet.</p>
      )}
    </Frame>
  );
}
