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
import { TideMascot } from '../mascot/TideMascot';
import { IconSpark } from '../ui/CadenceIcons';
import { useCoach } from '../coach/CoachProvider';
import { AiPrefill } from '../coach/QuickLogBar';
import { Num } from '../ui/Num';
import { useToast } from '../ui/Toast';
import { cx, EmptyState, InlineError } from '../ui/kit';

/**
 * Rate-of-change slider with a responsive projected weight cone.
 * Open hairline layout on the canvas: Electric Cobalt planned path + target line, Sunburst Gold ±25% cone,
 * and Vibrant Tangerine measured current pace. Zero gradients, zero nested cards.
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
      <EmptyState
        title="A weigh-in starts the projection"
        art={<TideMascot stage="steady" mood="idle" size={88} />}
        action={
          <Link href="/progress" className="btn btn-primary btn-sm tactile">
            Log weigh-in on Progress
          </Link>
        }
      >
        Log a weigh-in on Progress to model your weight pace and arrival window.
      </EmptyState>
    );
  }

  const direction = cone?.direction ?? 0;
  const rate = direction * pace;
  const pctPerWeek = (pace / start) * 100;
  const gap = dailyEnergyGap(rate);
  const suggested = tdeeKcal !== null ? Math.round((tdeeKcal + gap) / 10) * 10 : null;
  const measured = weight.rate_per_week ? weight.rate_per_week.value * toKg : null;
  const measuredWeeks =
    measured !== null && target !== null && direction !== 0 && Math.sign(measured) === direction && Math.abs(measured) > 0.02
      ? Math.abs(target - start) / Math.abs(measured)
      : null;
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
  const H = compact ? 236 : 300;
  const pts = cone?.points ?? [];
  const horizon = cone?.horizonWeeks ?? 8;
  const [lo, hi] = extent([...pts.flatMap((p) => [p.lo, p.hi]), target, start], 0.14, 1.5);
  const ticks = niceTicks(display(lo), display(hi), compact ? 3 : 4);
  const maxTickChars = Math.max(3, ...ticks.map((t) => fmtTrim(t, 1).length));
  const pad = {
    l: Math.max(compact ? 44 : 52, maxTickChars * 7 + 14),
    r: compact ? 14 : 20,
    t: 22,
    b: 32,
  };
  const x = linear([0, horizon], [pad.l, W - pad.r]);
  const y = linear([lo, hi], [H - pad.b, pad.t]);
  const tickY = linear([display(lo), display(hi)], [H - pad.b, pad.t]);

  // Space X-axis week ticks by pixel clearance so labels never collide on 390px phones or wide monitors.
  const minXGap = compact ? 54 : 74;
  const xTickPoints: typeof pts = [];
  let prevX = -Infinity;
  const lastPt = pts[pts.length - 1];
  const lastPtX = lastPt ? x(lastPt.week) : W - pad.r;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const px = x(p.week);
    const isLast = i === pts.length - 1;
    if (isLast) {
      if (px - prevX >= minXGap * 0.65 || xTickPoints.length === 0) xTickPoints.push(p);
    } else if (px - prevX >= minXGap && lastPtX - px >= minXGap * 0.75) {
      xTickPoints.push(p);
      prevX = px;
    }
  }

  const measuredClipWeek = measured !== null && measured !== 0 ? Math.min(horizon, Math.max(0, measured > 0 ? (hi - start) / measured : (lo - start) / measured)) : horizon;
  const planPts = pts.map((p) => ({ x: x(p.week), y: y(p.plan) }));
  const upperPts = pts.map((p) => ({ x: x(p.week), y: y(p.hi) }));
  const lowerPts = pts.map((p) => ({ x: x(p.week), y: y(p.lo) }));
  const planLine = linePath(planPts);
  const planLen = pathLength(planPts);
  const targetY = target !== null ? y(target) : pad.t + 20;
  const targetLabelY = targetY - 8 < pad.t + 12 ? Math.min(H - pad.b - 6, targetY + 14) : Math.max(pad.t + 12, targetY - 8);

  return (
    <div className="grid items-start gap-8 @3xl/goals:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
      <div className="min-w-0">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-[16px] font-semibold tracking-[-0.015em] text-ink">Projected weight cone</h3>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-3">
            <li className="flex items-center gap-1.5">
              <span className="h-[3px] w-3 shrink-0 rounded-[1px] bg-accent" aria-hidden /> On plan
            </li>
            <li className="flex items-center gap-1.5">
              <span className="h-[3px] w-3 shrink-0 rounded-[1px] bg-gold/65" aria-hidden /> ±25% pace band
            </li>
            {measured !== null ? (
              <li className="flex items-center gap-1.5">
                <span className="h-[3px] w-3 shrink-0 rounded-[1px] bg-coral" aria-hidden /> Measured ({signed(displayRate(measured), 2)} {rateUnit}/wk)
              </li>
            ) : null}
          </ul>
        </div>

        <div ref={wrapRef} className="w-full">
          {cone && target !== null && !targetBad ? (
            <ScrubChart
              width={W}
              height={H}
              xs={pts.map((p) => x(p.week))}
              tipY={8}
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
                      likely {fmtTrim(display(p.lo), 1)}–{fmtTrim(display(p.hi), 1)} {unit}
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
                        <line x1={pad.l} x2={W - pad.r} y1={tickY(t)} y2={tickY(t)} stroke="var(--line)" strokeDasharray="2 6" />
                        <text x={pad.l - 8} y={tickY(t)} textAnchor="end" dominantBaseline="central" fontSize={11} fontFamily="var(--font-sans)" className="tabular-nums" fill="var(--ink-3)">
                          {fmtTrim(t, 1)}
                        </text>
                      </g>
                    ))}
                    {xTickPoints.map((p, idx) => {
                      const isFirst = p.week === 0;
                      const isLast = idx === xTickPoints.length - 1 && x(p.week) > W - pad.r - 28;
                      return (
                        <text
                          key={p.week}
                          x={x(p.week)}
                          y={H - 8}
                          textAnchor={isFirst ? 'start' : isLast ? 'end' : 'middle'}
                          fontSize={11}
                          fontFamily="var(--font-sans)"
                          className="tabular-nums"
                          fill="var(--ink-3)"
                        >
                          {p.week === 0 ? 'now' : `${p.week}w`}
                        </text>
                      );
                    })}
                    {/* Target reference line (Electric Cobalt) */}
                    <line x1={pad.l} x2={W - pad.r} y1={targetY} y2={targetY} stroke="var(--accent)" strokeOpacity={0.75} strokeWidth={1.5} strokeDasharray="6 5" />
                    <text x={W - pad.r} y={targetLabelY} textAnchor="end" fontSize={11} fontWeight={700} fontFamily="var(--font-sans)" className="tabular-nums" fill="var(--accent-ink)">
                      TARGET {fmtTrim(display(target), 1)} {unit}
                    </text>
                    {/* Confidence cone (Sunburst Gold flat translucent wash + subtle boundary hairlines) */}
                    <path d={bandPath(upperPts, lowerPts)} fill="var(--gold)" fillOpacity={0.14} />
                    <path d={linePath(upperPts)} fill="none" stroke="var(--gold)" strokeOpacity={0.42} strokeWidth={1} strokeDasharray="3 4" />
                    <path d={linePath(lowerPts)} fill="none" stroke="var(--gold)" strokeOpacity={0.42} strokeWidth={1} strokeDasharray="3 4" />
                    {/* Measured current-pace trajectory (Vibrant Tangerine) */}
                    {measured !== null ? (
                      <line
                        x1={x(0)}
                        y1={y(start)}
                        x2={x(measuredClipWeek)}
                        y2={y(start + measured * measuredClipWeek)}
                        stroke="var(--coral)"
                        strokeWidth={1.8}
                        strokeDasharray="5 4"
                        strokeLinecap="round"
                      />
                    ) : null}
                    {/* Primary planned trajectory (Electric Cobalt) */}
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
                    <rect x={x(0) - 4} y={y(start) - 4} width={8} height={8} rx={1.5} fill="var(--elevated)" stroke="var(--ink)" strokeWidth={2} />
                    {cone.weeksToGoal !== null && cone.weeksToGoal <= horizon ? (
                      <path d={`M ${x(cone.weeksToGoal)} ${targetY + 5} v -18 l 10 3 -10 4`} stroke="var(--accent)" fill="var(--accent)" strokeWidth={2} />
                    ) : null}
                    {at ? (
                      <g>
                        <line x1={x(at.week)} x2={x(at.week)} y1={pad.t} y2={H - pad.b} stroke="var(--ink)" strokeDasharray="2 3" opacity={0.35} />
                        <rect x={x(at.week) - 4} y={y(at.plan) - 4} width={8} height={8} rx={1.5} fill="var(--accent)" stroke="var(--bg)" strokeWidth={2} />
                      </g>
                    ) : null}
                  </>
                );
              }}
            </ScrubChart>
          ) : (
            <p className="px-2 py-12 text-center text-[13px] text-ink-3">
              Enter a target between {fmtTrim(display(20), 2)} and {fmtTrim(display(400), 2)} {unit}.
            </p>
          )}
        </div>
      </div>

      {/* Hairline-separated control column (frameless, zero nested boxes) */}
      <div className="min-w-0 border-t border-line pt-6 @3xl/goals:border-l @3xl/goals:border-t-0 @3xl/goals:pl-7 @3xl/goals:pt-0">
        <div className="mb-4">
          <AiPrefill example={rateUnit === 'lb' ? 'Goal weight 168 lb at 0.9 lb/week' : 'Goal weight 76 kg at 0.4 kg/week'} onPlan={prefill} />
        </div>

        <div className="grid grid-cols-2 items-end gap-4">
          <div className="min-w-0">
            <span className="label">Trend now</span>
            <p className="text-[24px] font-semibold leading-none text-ink">
              <Num value={display(start)} decimals={1} unit={unit} estimated className="num-display" why="Current smoothed trend weight" />
            </p>
          </div>
          <label className="block">
            <span className="label">Target weight</span>
            <span
              className={cx(
                'inline-flex h-[42px] w-full items-center rounded-[12px] border bg-elevated px-3 transition-colors focus-within:border-accent focus-within:shadow-[0_0_0_3px_color-mix(in_oklab,var(--accent)_18%,transparent)]',
                targetBad ? 'border-err' : 'border-line-strong',
              )}
            >
              <input
                className="num min-w-0 flex-1 bg-transparent text-left text-[15px] font-semibold text-ink outline-none"
                inputMode="decimal"
                aria-invalid={targetBad}
                value={targetText ?? (defaultTarget !== null ? fmtTrim(display(defaultTarget), 1) : '')}
                onChange={(e) => setTargetText(e.target.value)}
              />
              <span className="ml-1.5 shrink-0 select-none text-[12.5px] font-medium text-ink-3">{unit}</span>
            </span>
          </label>
        </div>

        <label className="mt-5 block">
          <span className="label flex items-baseline justify-between gap-2">
            <span>Weekly pace</span>
            <span className="num text-[14px] font-semibold normal-case tracking-normal text-ink">
              {direction === 0 ? 'Hold steady' : `${signed(displayRate(rate), 2)} ${rateUnit}/wk`}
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
          <span className="flex justify-between text-[11.5px] text-ink-3">
            <span>Gentle</span>
            <span className="num font-medium text-ink-2">{fmtTrim(pctPerWeek, 2)}% BW/wk</span>
            <span>Fast</span>
          </span>
        </label>

        {direction < 0 && pctPerWeek > 1 ? (
          <p className="mt-2.5 border-l-2 border-attn pl-3 text-[12.5px] font-medium leading-snug text-attn">
            Above 1% body weight/week — aggressive deficit.
          </p>
        ) : null}

        <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-4 border-t border-line pt-4">
          <div>
            <dt className="text-[12px] font-medium text-ink-3">Weeks to goal</dt>
            <dd className="mt-1 text-[20px] font-semibold leading-none text-ink">
              <Num
                value={cone?.weeksToGoal ?? null}
                decimals={cone?.weeksToGoal !== null && (cone?.weeksToGoal ?? 0) < 10 ? 1 : 0}
                estimated={cone?.weeksToGoal != null}
                className="num-display"
                why="Distance ÷ planned pace"
                unknownTip={direction === 0 ? 'At target' : 'Needs target'}
              />
            </dd>
          </div>
          <div>
            <dt className="text-[12px] font-medium text-ink-3">Est. arrival</dt>
            <dd className="num mt-1 text-[15px] font-semibold text-ink">{cone?.arrival ? fmtDate(cone.arrival, { weekday: false, year: true }) : '—'}</dd>
          </div>
          <div>
            <dt className="text-[12px] font-medium text-ink-3">Daily energy gap</dt>
            <dd className="mt-1 text-[15px] font-semibold text-ink">
              <span className="num">{direction === 0 ? '0' : signed(kcalToDisplay(gap, units.energy_unit))}</span>{' '}
              <span className="text-[12px] font-medium text-ink-3">{units.energy_unit}</span>
            </dd>
          </div>
          <div>
            <dt className="text-[12px] font-medium text-ink-3">At current pace</dt>
            <dd className="mt-1 text-[15px] font-semibold text-ink">
              <Num
                value={measuredWeeks}
                decimals={0}
                unit="wk"
                estimated={measuredWeeks !== null}
                why="Distance ÷ current measured rate"
                unknownTip={measured === null ? 'Needs more weigh-ins' : 'Trend not moving toward target'}
              />
            </dd>
          </div>
        </dl>

        {error ? (
          <div className="mt-4">
            <InlineError error={error} />
          </div>
        ) : null}

        <div className="mt-5 space-y-2 border-t border-line pt-4">
          <button type="button" className="btn btn-primary tactile w-full" disabled={busy || targetBad} onClick={() => void save()}>
            {busy ? <Loader2 size={15} className="animate-spin" /> : null} Set weight goal
          </button>
          {suggested !== null && direction !== 0 ? (
            <button type="button" className="btn btn-sm tactile w-full" onClick={() => onUseEnergy(suggested)} title="Estimated expenditure plus daily energy gap">
              Use ~{formatEnergy(suggested, units)} in targets
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-quiet btn-sm tactile w-full"
            disabled={busy || targetBad}
            onClick={() =>
              target !== null &&
              coach.compose(`Review my weight goal of ${fmtTrim(display(target), 2)} ${unit} at ${signed(displayRate(rate), 2)} ${rateUnit}/week. Show me the proposal for approval.`, 'tdee')
            }
          >
            <IconSpark size={14} /> Ask Coach to review &amp; approve
          </button>
        </div>
      </div>
    </div>
  );
}
