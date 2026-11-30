'use client';

import { Loader2 } from 'lucide-react';
import { useMemo, useRef, useState, type CSSProperties } from 'react';
import { api, notifyDataChanged, type ProgressOverviewDto } from '../../lib/client/api';
import { fmt, fmtDate, fmtTrim, localDate, signed, toNumber } from '../../lib/client/format';
import { bandPath, extent, linear, linePath, niceTicks } from '../../lib/client/geometry';
import { dailyEnergyGap, projectCone } from '../../lib/client/goal-math';
import type { QuickAction } from '../../lib/client/quicklog';
import { ScrubChart } from '../charts/Scrub';
import { AiPrefill } from '../coach/QuickLogBar';
import { celebrateFrom } from '../ui/Celebrate';
import { Num } from '../ui/Num';
import { useToast } from '../ui/Toast';
import { EmptyState, InlineError } from '../ui/kit';

/**
 * Rate-of-change slider with a projected weight cone: pick a target and a pace, see when you would arrive and how
 * wide "about then" really is. The plan line and cone are projections; the dashed ray is your measured pace.
 */
export function WeightCone({
  weight,
  tdeeKcal,
  active,
  onUseEnergy,
}: {
  weight: ProgressOverviewDto['weight'] | null;
  tdeeKcal: number | null;
  active: { target_weight_kg: number | null; target_rate_kg_per_week: number | null } | null;
  /** Hands the suggested intake to the macro builder. */
  onUseEnergy: (kcal: number) => void;
}) {
  const toast = useToast();
  const saveRef = useRef<HTMLButtonElement>(null);
  const latest = weight?.trend[weight.trend.length - 1] ?? null;
  // Goals are stored in kilograms, so the projection works in kilograms whatever unit the trend is shown in.
  const toKg = weight?.unit === 'lb' ? 1 / 2.20462 : 1;
  const start = latest ? latest.value * toKg : null;
  const half = latest && latest.ci95_low !== null && latest.ci95_high !== null ? ((latest.ci95_high - latest.ci95_low) / 2) * toKg : 0;
  const unit = 'kg';

  const [targetText, setTargetText] = useState<string | null>(null);
  const [paceState, setPaceState] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const defaultTarget = active?.target_weight_kg ?? (start !== null ? Math.round((start - 2) * 2) / 2 : null);
  const target = targetText !== null ? toNumber(targetText) : defaultTarget;
  const pace = paceState ?? Math.abs(active?.target_rate_kg_per_week ?? 0.35);
  const today = localDate();

  const cone = useMemo(() => (start !== null && target !== null ? projectCone({ start, startHalfWidth: half, target, pace, today }) : null), [start, half, target, pace, today]);

  if (start === null || !weight) {
    return (
      <EmptyState title="A weigh-in starts the projection">
        The cone starts from your current trend weight. Log one in the bar above — “Weight 77.8kg” — and it appears here.
      </EmptyState>
    );
  }

  const direction = cone?.direction ?? 0;
  const rate = direction * pace;
  const pctPerWeek = (pace / start) * 100;
  const gap = dailyEnergyGap(rate);
  const suggested = tdeeKcal !== null ? Math.round((tdeeKcal + gap) / 10) * 10 : null;
  const measured = weight.rate_per_week ? weight.rate_per_week.value * toKg : null;
  const measuredWeeks = measured !== null && target !== null && direction !== 0 && Math.sign(measured) === direction && Math.abs(measured) > 0.02 ? Math.abs(target - start) / Math.abs(measured) : null;
  const targetBad = target === null || target < 20 || target > 400;

  const save = async () => {
    if (target === null || targetBad) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.goals.activate({ kind: 'body_weight', target_weight_kg: target, target_rate_kg_per_week: Number(rate.toFixed(2)) });
      notifyDataChanged();
      celebrateFrom(saveRef.current, { tone: 'ok', label: 'Goal set' });
      toast.push({ title: `Weight goal set · ${fmtTrim(target, 1)} ${unit}`, detail: [`${signed(rate, 2)} kg/week`, ...res.safety_notes].join(' · '), tone: res.safety_notes.length > 0 ? 'attn' : 'ok' });
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  const prefill = (actions: QuickAction[]): boolean => {
    const goal = actions.find((a): a is QuickAction & { kind: 'goal' } => a.kind === 'goal' && (a.values.target_weight_kg != null || a.values.target_rate_kg_per_week != null));
    if (!goal) return false;
    if (goal.values.target_weight_kg != null) setTargetText(fmtTrim(goal.values.target_weight_kg, 1));
    if (goal.values.target_rate_kg_per_week != null) setPaceState(Math.min(1, Math.max(0.05, Math.abs(goal.values.target_rate_kg_per_week))));
    return true;
  };

  // ── chart geometry
  const W = 760;
  const H = 300;
  const pad = { l: 46, r: 20, t: 20, b: 30 };
  const pts = cone?.points ?? [];
  const horizon = cone?.horizonWeeks ?? 8;
  const x = linear([0, horizon], [pad.l, W - pad.r]);
  const [lo, hi] = extent([...pts.flatMap((p) => [p.lo, p.hi]), target, start], 0.1, 1.5);
  const y = linear([lo, hi], [H - pad.b, pad.t]);
  const ticks = niceTicks(lo, hi, 4);
  const weekStep = Math.max(1, Math.ceil(horizon / 8));
  // Stop the measured-pace ray where it leaves the plot rather than drawing outside it.
  const measuredClipWeek = measured !== null && measured !== 0 ? Math.min(horizon, Math.max(0, measured > 0 ? (hi - start) / measured : (lo - start) / measured)) : horizon;

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      <div className="panel px-3 py-4 sm:px-5 lg:col-span-8">
        {cone && target !== null && !targetBad ? (
          <ScrubChart
            width={W}
            height={H}
            xs={pts.map((p) => x(p.week))}
            tipY={6}
            label={`Projected weight from ${fmtTrim(start, 1)} to ${fmtTrim(target, 1)} ${unit} at ${fmtTrim(pace, 2)} kg per week`}
            tip={(i) => {
              const p = pts[i];
              if (!p) return null;
              return (
                <>
                  <span className="block text-[10.5px] font-bold uppercase tracking-[0.1em] opacity-70">
                    {p.week === 0 ? 'Today' : `Week ${p.week}`} · {fmtDate(p.date, { weekday: false })}
                  </span>
                  <span className="num block text-[13px] font-semibold">
                    ~{fmtTrim(p.plan, 1)} {unit} on plan
                  </span>
                  <span className="num block opacity-80">
                    likely {fmtTrim(p.lo, 1)}–{fmtTrim(p.hi, 1)}
                  </span>
                </>
              );
            }}
          >
            {(activeIdx) => {
              const at = activeIdx !== null ? pts[activeIdx] : undefined;
              return (
                <>
                  {ticks.map((t) => (
                    <g key={t}>
                      <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="var(--line)" strokeDasharray="2 6" />
                      <text x={pad.l - 8} y={y(t)} textAnchor="end" dominantBaseline="central" fontSize={11.5} fontFamily="var(--font-mono)" fill="var(--ink-3)">
                        {fmtTrim(t, 1)}
                      </text>
                    </g>
                  ))}
                  {pts
                    .filter((p) => p.week % weekStep === 0)
                    .map((p) => (
                      <text key={p.week} x={x(p.week)} y={H - 9} textAnchor={p.week === 0 ? 'start' : 'middle'} fontSize={11} fontFamily="var(--font-mono)" fill="var(--ink-3)">
                        {p.week === 0 ? 'now' : `${p.week} w`}
                      </text>
                    ))}
                  {/* target line */}
                  <line x1={pad.l} x2={W - pad.r} y1={y(target)} y2={y(target)} stroke="var(--ok)" strokeWidth={1.4} strokeDasharray="6 5" />
                  <text x={W - pad.r} y={y(target) - 7} textAnchor="end" fontSize={11} fontWeight={700} fill="var(--ok)">
                    TARGET {fmtTrim(target, 1)} {unit}
                  </text>
                  <path d={bandPath(pts.map((p) => ({ x: x(p.week), y: y(p.hi) })), pts.map((p) => ({ x: x(p.week), y: y(p.lo) })))} fill="var(--accent)" opacity={0.15} />
                  {measured !== null ? (
                    <line x1={x(0)} y1={y(start)} x2={x(measuredClipWeek)} y2={y(start + measured * measuredClipWeek)} stroke="var(--cobalt)" strokeWidth={1.8} strokeDasharray="3 5" strokeLinecap="round" />
                  ) : null}
                  <path d={linePath(pts.map((p) => ({ x: x(p.week), y: y(p.plan) })))} fill="none" stroke="var(--accent)" strokeWidth={2.8} strokeLinecap="round" strokeLinejoin="round" />
                  <circle cx={x(0)} cy={y(start)} r={5} fill="var(--bg)" stroke="var(--ink)" strokeWidth={2} />
                  {cone.weeksToGoal !== null && cone.weeksToGoal <= horizon ? <circle cx={x(cone.weeksToGoal)} cy={y(target)} r={6.5} fill="var(--ok)" stroke="var(--bg)" strokeWidth={2.5} /> : null}
                  {at ? (
                    <g>
                      <line x1={x(at.week)} x2={x(at.week)} y1={pad.t} y2={H - pad.b} stroke="var(--ink)" opacity={0.4} />
                      <circle cx={x(at.week)} cy={y(at.plan)} r={5.5} fill="var(--accent)" stroke="var(--bg)" strokeWidth={2.5} />
                    </g>
                  ) : null}
                </>
              );
            }}
          </ScrubChart>
        ) : (
          <p className="px-2 py-10 text-center text-[13px] text-ink-3">Enter a target between 20 and 400 {unit} to draw the projection.</p>
        )}
        <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1 px-1 text-[11.5px] text-ink-3">
          <li className="flex items-center gap-1.5">
            <span className="h-[3px] w-5 rounded-full bg-accent" /> On plan
          </li>
          <li className="flex items-center gap-1.5">
            <span className="h-2.5 w-5 rounded-sm bg-accent/20" /> Pace 25 % slower to 25 % faster, plus today&apos;s trend uncertainty
          </li>
          {measured !== null ? (
            <li className="flex items-center gap-1.5">
              <span className="h-0 w-5 border-t-2 border-dashed border-cobalt" /> Your measured pace ({signed(measured, 2)} kg/week)
            </li>
          ) : null}
        </ul>
        <p className="mt-2 px-1 text-[11.5px] leading-snug text-ink-3">A projection, not a promise: real weight loss is rarely a straight line, and the cone is a planning aid rather than a statistical forecast.</p>
      </div>

      <div className="lg:col-span-4">
        <div className="panel px-5 py-5">
          <div className="mb-3">
            <AiPrefill example="Reach 76 kg at 0.4 kg/week" onPlan={prefill} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <span className="label">Trend now</span>
              <p className="text-[24px] font-semibold leading-none text-ink">
                <Num value={start} decimals={1} unit={unit} estimated why="Today's filtered trend weight — the projection starts here" />
              </p>
              {weight.unit === 'lb' && latest ? <p className="num mt-1 text-[11px] text-ink-3">≈ {fmtTrim(latest.value, 1)} lb · goals are stored in kg</p> : null}
            </div>
            <label className="block">
              <span className="label">Target · {unit}</span>
              <input className="input input-num" inputMode="decimal" aria-invalid={targetBad} value={targetText ?? (defaultTarget !== null ? fmtTrim(defaultTarget, 1) : '')} onChange={(e) => setTargetText(e.target.value)} />
            </label>
          </div>

          <label className="mt-4 block">
            <span className="label flex items-baseline justify-between">
              <span>Rate of change</span>
              <span className="num text-[13px] normal-case tracking-normal text-ink">
                {direction === 0 ? 'hold' : `${signed(rate, 2)} kg / week`}
              </span>
            </span>
            <input
              className="range"
              type="range"
              min={0.05}
              max={1}
              step={0.05}
              value={pace}
              style={{ '--fill': `${((pace - 0.05) / 0.95) * 100}%` } as CSSProperties}
              aria-valuetext={`${fmtTrim(pace, 2)} kilograms per week`}
              onChange={(e) => setPaceState(Number(e.target.value))}
            />
            <span className="flex justify-between text-[10.5px] text-ink-3">
              <span>gentle</span>
              <span className="num">{fmtTrim(pctPerWeek, 2)} % of body weight / week</span>
              <span>fast</span>
            </span>
          </label>
          {direction < 0 && pctPerWeek > 1 ? <p className="mt-2 text-[12px] leading-snug text-attn">More than 1 % of body weight per week. That pace is hard to sustain and costs lean mass for most people — this is not medical advice.</p> : null}

          <dl className="mt-4 grid grid-cols-2 gap-x-3 gap-y-3 border-t border-line pt-4">
            <div>
              <dt className="text-[10.5px] font-bold uppercase tracking-[0.1em] text-ink-3">Weeks to goal</dt>
              <dd className="mt-0.5 text-[22px] font-semibold leading-none text-ink">
                <Num value={cone?.weeksToGoal ?? null} decimals={cone?.weeksToGoal !== null && (cone?.weeksToGoal ?? 0) < 10 ? 1 : 0} estimated={cone?.weeksToGoal != null} why="Distance to target ÷ planned pace" unknownTip={direction === 0 ? 'Already at the target' : 'Needs a target'} />
              </dd>
            </div>
            <div>
              <dt className="text-[10.5px] font-bold uppercase tracking-[0.1em] text-ink-3">Arrives about</dt>
              <dd className="num mt-0.5 text-[15px] font-semibold text-ink">{cone?.arrival ? fmtDate(cone.arrival, { weekday: false, year: true }) : '—'}</dd>
            </div>
            <div>
              <dt className="text-[10.5px] font-bold uppercase tracking-[0.1em] text-ink-3">Daily energy gap</dt>
              <dd className="mt-0.5 text-[15px] font-semibold text-ink">
                <span className="num">{direction === 0 ? '0' : signed(Math.round(gap))}</span> <span className="text-[11px] font-medium text-ink-3">kcal</span>
              </dd>
            </div>
            <div>
              <dt className="text-[10.5px] font-bold uppercase tracking-[0.1em] text-ink-3">At measured pace</dt>
              <dd className="mt-0.5 text-[15px] font-semibold text-ink">
                <Num value={measuredWeeks} decimals={0} unit="weeks" estimated={measuredWeeks !== null} why="Distance to target ÷ your current measured rate" unknownTip={measured === null ? 'Needs more weigh-ins to measure a rate' : 'Your trend is flat or moving away from this target'} />
              </dd>
            </div>
          </dl>

          {suggested !== null && direction !== 0 ? (
            <button type="button" className="btn btn-sm tactile mt-4 w-full" onClick={() => onUseEnergy(suggested)} title="Estimated expenditure plus the daily energy gap">
              Use ~{fmt(suggested)} kcal in the macro builder
            </button>
          ) : null}
          {error ? <InlineError error={error} /> : null}
          <button ref={saveRef} type="button" className="btn btn-primary tactile mt-2 w-full" disabled={busy || targetBad} onClick={() => void save()}>
            {busy ? <Loader2 size={15} className="animate-spin" /> : null} Set weight goal
          </button>
          <p className="mt-2 text-[11px] leading-snug text-ink-3">Replaces your current weight goal from today. The previous one stays in history.</p>
        </div>
      </div>
    </div>
  );
}
