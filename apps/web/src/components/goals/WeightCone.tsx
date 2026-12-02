'use client';

import { Loader2 } from 'lucide-react';
import { useMemo, useState, type CSSProperties } from 'react';
import { api, notifyDataChanged, type ProgressOverviewDto } from '../../lib/client/api';
import Link from 'next/link';
import { playSound } from '../../lib/client/sound';
import { useUnits, displayToKg, kgToDisplay, weightDeltaUnit, formatEnergy, kcalToDisplay } from '../../lib/client/units';
import { fmtDate, fmtTrim, localDate, signed, toNumber } from '../../lib/client/format';
import { bandPath, extent, linear, linePath, niceTicks } from '../../lib/client/geometry';
import { dailyEnergyGap, projectCone } from '../../lib/client/goal-math';
import type { QuickAction } from '../../lib/client/quicklog';
import { pathLength, ScrubChart, useContainerWidth } from '../charts/Scrub';
import { IconSpark } from '../ui/CadenceIcons';
import { useCoach } from '../coach/CoachProvider';
import { AiPrefill } from '../coach/QuickLogBar';
import { Num } from '../ui/Num';
import { useToast } from '../ui/Toast';
import { EmptyState, InlineError } from '../ui/kit';

/**
 * Rate-of-change slider with a responsive projected weight cone.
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
  onUseEnergy: (kcal: number) => void;
}) {
  const [wrapRef, measuredW] = useContainerWidth<HTMLDivElement>(680);
  const coach = useCoach();
  const toast = useToast();
  const latest = weight?.trend[weight.trend.length - 1] ?? null;
  const toKg = displayToKg(1, weight?.unit ?? 'kg');
  const start = latest ? latest.value * toKg : null;
  const half = latest && latest.ci95_low !== null && latest.ci95_high !== null ? ((latest.ci95_high - latest.ci95_low) / 2) * toKg : 0;
  const units = useUnits();
  const unit = units.body_weight_unit;
  const rateUnit = weightDeltaUnit(units);
  const display = (kg: number) => kgToDisplay(kg, unit);
  const displayRate = (kg: number) => kgToDisplay(kg, rateUnit);

  const [targetText, setTargetText] = useState<string | null>(null);
  const [paceState, setPaceState] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const defaultTarget = active?.target_weight_kg ?? (start !== null ? Math.round((start - 2) * 2) / 2 : null);
  const typedTarget = targetText === null ? null : toNumber(targetText);
  const target = targetText === null ? defaultTarget : typedTarget === null ? null : displayToKg(typedTarget, unit);
  const pace = paceState ?? Math.abs(active?.target_rate_kg_per_week ?? 0.35);
  const today = localDate();

  const cone = useMemo(() => (start !== null && target !== null ? projectCone({ start, startHalfWidth: half, target, pace, today }) : null), [start, half, target, pace, today]);

  if (start === null || !weight) {
    return (
      <EmptyState title="A weigh-in starts the projection">
        Log a weigh-in on <Link href="/progress" className="link-target font-semibold text-accent-ink underline">Progress</Link> to project your weight pace.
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
      playSound('goal');
      notifyDataChanged();
      toast.push({
        title: `Weight goal set · ${fmtTrim(display(target), 1)} ${unit}`,
        detail: [`${signed(displayRate(rate), 2)} ${rateUnit}/wk`, ...res.safety_notes].join(' · '),
        tone: res.safety_notes.length > 0 ? 'attn' : 'ok',
      });
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  const prefill = (actions: QuickAction[]): boolean => {
    const goal = actions.find((a): a is QuickAction & { kind: 'goal' } => a.kind === 'goal' && (a.values.target_weight_kg != null || a.values.target_rate_kg_per_week != null));
    if (!goal) return false;
    if (goal.values.target_weight_kg != null) setTargetText(fmtTrim(display(goal.values.target_weight_kg), 1));
    if (goal.values.target_rate_kg_per_week != null) setPaceState(Math.min(1, Math.max(0.05, Math.abs(goal.values.target_rate_kg_per_week))));
    return true;
  };

  const W = Math.max(280, measuredW);
  const compact = W < 440;
  const H = compact ? 228 : 286;
  const pad = { l: compact ? 40 : 46, r: compact ? 12 : 18, t: 18, b: 30 };
  const pts = cone?.points ?? [];
  const horizon = cone?.horizonWeeks ?? 8;
  const x = linear([0, horizon], [pad.l, W - pad.r]);
  const [lo, hi] = extent([...pts.flatMap((p) => [p.lo, p.hi]), target, start], 0.12, 1.5);
  const y = linear([lo, hi], [H - pad.b, pad.t]);
  const ticks = niceTicks(lo, hi, compact ? 3 : 4);
  const maxXTicks = compact ? 4 : 7;
  const weekStep = Math.max(1, Math.ceil(horizon / maxXTicks));
  const measuredClipWeek = measured !== null && measured !== 0 ? Math.min(horizon, Math.max(0, measured > 0 ? (hi - start) / measured : (lo - start) / measured)) : horizon;
  const planPts = pts.map((p) => ({ x: x(p.week), y: y(p.plan) }));
  const planLine = linePath(planPts);
  const planLen = pathLength(planPts);
  const targetY = target !== null ? y(target) : pad.t + 20;
  const targetLabelY = targetY - 7 < pad.t + 12 ? Math.min(H - pad.b - 6, targetY + 14) : Math.max(pad.t + 12, targetY - 7);

  return (
    <div className="grid items-start gap-4 @3xl/goals:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <div className="card min-w-0 p-4 sm:p-5">
        <h3 className="mb-2 text-lg font-semibold tracking-tight text-ink">Weight projection</h3>
        <div ref={wrapRef} className="w-full">
          {cone && target !== null && !targetBad ? (
            <ScrubChart
              width={W}
              height={H}
              xs={pts.map((p) => x(p.week))}
              tipY={6}
              label={`Projected weight from ${fmtTrim(display(start), 1)} to ${fmtTrim(display(target), 1)} ${unit} at ${fmtTrim(displayRate(pace), 2)} ${rateUnit} per week`}
              tip={(i) => {
                const p = pts[i];
                if (!p) return null;
                return (
                  <>
                    <span className="block text-[10.5px] font-bold uppercase tracking-[0.1em]">
                      {p.week === 0 ? 'Today' : `Week ${p.week}`} · {fmtDate(p.date, { weekday: false })}
                    </span>
                    <span className="num block text-[13px] font-semibold">
                      ~{fmtTrim(display(p.plan), 1)} {unit} on plan
                    </span>
                    <span className="num block">
                      likely {fmtTrim(display(p.lo), 1)}–{fmtTrim(display(p.hi), 1)}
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
                        <text x={pad.l - 7} y={y(t)} textAnchor="end" dominantBaseline="central" fontSize={11} fontFamily="var(--font-sans)" className="tabular-nums" fill="var(--ink-3)">
                          {fmtTrim(display(t), 1)}
                        </text>
                      </g>
                    ))}
                    {pts
                      .filter((p) => p.week % weekStep === 0)
                      .map((p) => (
                        <text key={p.week} x={x(p.week)} y={H - 8} textAnchor={p.week === 0 ? 'start' : 'middle'} fontSize={11} fontFamily="var(--font-sans)" className="tabular-nums" fill="var(--ink-3)">
                          {p.week === 0 ? 'now' : `${p.week}w`}
                        </text>
                      ))}
                    {/* target line */}
                    <line x1={pad.l} x2={W - pad.r} y1={targetY} y2={targetY} stroke="var(--ok)" strokeWidth={1.4} strokeDasharray="6 5" />
                    <text x={W - pad.r} y={targetLabelY} textAnchor="end" fontSize={11} fontWeight={700} fontFamily="var(--font-sans)" className="tabular-nums" fill="var(--ok)">
                      TARGET {fmtTrim(display(target), 1)} {unit}
                    </text>
                    <path d={bandPath(pts.map((p) => ({ x: x(p.week), y: y(p.hi) })), pts.map((p) => ({ x: x(p.week), y: y(p.lo) })))} fill="var(--accent)" fillOpacity={0.12} />
                    {measured !== null ? (
                      <line x1={x(0)} y1={y(start)} x2={x(measuredClipWeek)} y2={y(start + measured * measuredClipWeek)} stroke="var(--cobalt)" strokeWidth={1.7} strokeDasharray="3 5" strokeLinecap="round" />
                    ) : null}
                    <path
                      className="arc-draw"
                      d={planLine}
                      fill="none"
                      stroke="var(--accent)"
                      strokeWidth={2.5}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeDasharray={`${planLen} ${planLen}`}
                      strokeDashoffset={0}
                      style={{ ['--len' as string]: planLen } as CSSProperties}
                    />
                    <rect x={x(0) - 4} y={y(start) - 4} width={8} height={8} rx={1} fill="var(--bg)" stroke="var(--ink)" strokeWidth={2} />
                    {cone.weeksToGoal !== null && cone.weeksToGoal <= horizon ? (
                      <path d={`M ${x(cone.weeksToGoal)} ${targetY + 5} v -18 l 10 3 -10 4`} stroke="var(--ok)" fill="var(--ok)" strokeWidth={2} />
                    ) : null}
                    {at ? (
                      <g>
                        <line x1={x(at.week)} x2={x(at.week)} y1={pad.t} y2={H - pad.b} stroke="var(--ink)" opacity={0.35} />
                        <rect x={x(at.week) - 4} y={y(at.plan) - 4} width={8} height={8} rx={1} fill="var(--accent)" stroke="var(--bg)" strokeWidth={2} />
                      </g>
                    ) : null}
                  </>
                );
              }}
            </ScrubChart>
          ) : (
            <p className="px-2 py-10 text-center text-[13px] text-ink-3">Enter a target between {fmtTrim(display(20), 2)} and {fmtTrim(display(400), 2)} {unit}.</p>
          )}
        </div>
        <ul className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1 px-1 text-[11.5px] text-ink-3">
          <li className="flex items-center gap-1.5">
            <span className="h-[3px] w-4 rounded-full bg-accent" /> On plan
          </li>
          <li className="flex items-center gap-1.5">
            <span className="h-2.5 w-4 rounded-sm bg-accent/20" /> ±25% pace band
          </li>
          {measured !== null ? (
            <li className="flex items-center gap-1.5">
              <span className="h-0 w-4 border-t-2 border-dashed border-cobalt" /> Measured ({signed(displayRate(measured), 2)} {rateUnit}/wk)
            </li>
          ) : null}
        </ul>
      </div>

      <div className="card min-w-0 p-4 sm:p-5">
        <div>
          <div className="mb-3">
            <AiPrefill example={rateUnit === 'lb' ? 'Goal weight 168 lb at 0.9 lb/week' : 'Goal weight 76 kg at 0.4 kg/week'} onPlan={prefill} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="min-w-0">
              <span className="label">Trend now</span>
              <p className="text-[22px] font-semibold leading-none text-ink sm:text-[24px]">
                <Num value={display(start)} decimals={1} unit={unit} estimated why="Current smoothed trend weight" />
              </p>
            </div>
            <label className="block">
              <span className="label">Target ({unit})</span>
              <input className="input input-num" inputMode="decimal" aria-invalid={targetBad} value={targetText ?? (defaultTarget !== null ? fmtTrim(display(defaultTarget), 1) : '')} onChange={(e) => setTargetText(e.target.value)} />
            </label>
          </div>

          <label className="mt-4 block">
            <span className="label flex items-baseline justify-between gap-2">
              <span>Rate</span>
              <span className="num text-[13px] normal-case tracking-normal text-ink">
                {direction === 0 ? 'hold' : `${signed(displayRate(rate), 2)} ${rateUnit}/wk`}
              </span>
            </span>
            <input
              className="range min-h-11"
              type="range"
              min={0.05}
              max={1}
              step={0.05}
              value={pace}
              style={{ '--fill': `${((pace - 0.05) / 0.95) * 100}%` } as CSSProperties}
              aria-valuetext={`${fmtTrim(displayRate(pace), 2)} ${rateUnit} per week`}
              onChange={(e) => setPaceState(Number(e.target.value))}
            />
            <span className="flex justify-between text-[10.5px] text-ink-3">
              <span>gentle</span>
              <span className="num">{fmtTrim(pctPerWeek, 2)}% BW/wk</span>
              <span>fast</span>
            </span>
          </label>
          {direction < 0 && pctPerWeek > 1 ? <p className="mt-2 text-[12px] leading-snug text-attn">Above 1% BW/wk — aggressive deficit.</p> : null}

          <dl className="mt-4 grid grid-cols-2 gap-x-3 gap-y-3 border-t border-line pt-4">
            <div>
              <dt className="text-[10.5px] font-bold uppercase tracking-[0.1em] text-ink-3">Weeks to goal</dt>
              <dd className="mt-0.5 text-[20px] font-semibold leading-none text-ink sm:text-[22px]">
                <Num value={cone?.weeksToGoal ?? null} decimals={cone?.weeksToGoal !== null && (cone?.weeksToGoal ?? 0) < 10 ? 1 : 0} estimated={cone?.weeksToGoal != null} why="Distance ÷ planned pace" unknownTip={direction === 0 ? 'At target' : 'Needs target'} />
              </dd>
            </div>
            <div>
              <dt className="text-[10.5px] font-bold uppercase tracking-[0.1em] text-ink-3">Est. arrival</dt>
              <dd className="num mt-0.5 text-[14.5px] font-semibold text-ink">{cone?.arrival ? fmtDate(cone.arrival, { weekday: false, year: true }) : '—'}</dd>
            </div>
            <div>
              <dt className="text-[10.5px] font-bold uppercase tracking-[0.1em] text-ink-3">Daily gap</dt>
              <dd className="mt-0.5 text-[14.5px] font-semibold text-ink">
                <span className="num">{direction === 0 ? '0' : signed(kcalToDisplay(gap, units.energy_unit))}</span> <span className="text-[11px] font-medium text-ink-3">{units.energy_unit}</span>
              </dd>
            </div>
            <div>
              <dt className="text-[10.5px] font-bold uppercase tracking-[0.1em] text-ink-3">At current pace</dt>
              <dd className="mt-0.5 text-[14.5px] font-semibold text-ink">
                <Num value={measuredWeeks} decimals={0} unit="wk" estimated={measuredWeeks !== null} why="Distance ÷ current measured rate" unknownTip={measured === null ? 'Needs more weigh-ins' : 'Trend not moving toward target'} />
              </dd>
            </div>
          </dl>

          {suggested !== null && direction !== 0 ? (
            <button type="button" className="btn btn-sm tactile mt-4 w-full" onClick={() => onUseEnergy(suggested)} title="Estimated expenditure plus daily energy gap">
              Use ~{formatEnergy(suggested, units)} in targets
            </button>
          ) : null}
          <button type="button" className="btn btn-quiet btn-sm tactile mt-3 w-full" disabled={busy || targetBad}
            onClick={() => target !== null && coach.compose(`Review my weight goal of ${fmtTrim(display(target), 2)} ${unit} at ${signed(displayRate(rate), 2)} ${rateUnit}/week. Show me the proposal for approval.`, 'tdee')}>
            <IconSpark size={15} /> Ask Coach to review &amp; approve
          </button>
          {error ? <InlineError error={error} /> : null}
          <button type="button" className="btn btn-primary tactile mt-2 w-full" disabled={busy || targetBad} onClick={() => void save()}>
            {busy ? <Loader2 size={15} className="animate-spin" /> : null} Set weight goal
          </button>
        </div>
      </div>
    </div>
  );
}
