'use client';

import { Plus } from 'lucide-react';
import { useMemo, useState, type CSSProperties } from 'react';
import type { ProgressOverviewDto } from '../../lib/client/api';
import { useUnits, displayToKg, kgToDisplay, weightDeltaUnit } from '../../lib/client/units';
import { daysBetween, fmtDate, fmtTrim } from '../../lib/client/format';
import { bandPath, extent, linear, linePath, niceTicks } from '../../lib/client/geometry';
import { pathLength, ScrubChart, useContainerWidth } from '../charts/Scrub';
import { TideMascot } from '../mascot/TideMascot';
import { Delta, Num } from '../ui/Num';
import { EmptyState } from '../ui/kit';

type Layer = 'band' | 'ewma' | 'raw';

const LAYERS: { key: Layer; label: string; tip: string; swatchClass: string }[] = [
  { key: 'band', label: '95% CI', tip: 'Kalman 95% confidence interval', swatchClass: 'bg-gold/65' },
  { key: 'ewma', label: 'EWMA', tip: 'Exponentially-weighted average', swatchClass: 'bg-coral' },
  { key: 'raw', label: 'Weigh-ins', tip: 'Raw scale readings', swatchClass: 'bg-ink-2' },
];

/**
 * Responsive weight chart: Electric Cobalt Kalman trend + flat translucent area wash + Sunburst Gold 95% CI band +
 * Vibrant Tangerine EWMA + geometric scale weigh-ins. Frameless on the open canvas with zero gradients.
 */
export function WeightChart({ weight, onOpenLog }: { weight: ProgressOverviewDto['weight']; onOpenLog?: () => void }) {
  const [wrapRef, measuredW] = useContainerWidth<HTMLDivElement>(880);
  const [on, setOn] = useState<Record<Layer, boolean>>({ band: true, ewma: true, raw: true });
  const units = useUnits();
  const unit = units.body_weight_unit;
  const display = (value: number) => kgToDisplay(displayToKg(value, weight.unit), unit);
  const rateUnit = weightDeltaUnit(units);
  const displayRate = (value: number) => kgToDisplay(displayToKg(value, weight.unit), rateUnit);

  const W = Math.max(280, measuredW);
  const compact = W < 440;
  const H = compact ? 236 : W < 720 ? 286 : 336;

  const model = useMemo(() => {
    const trend = weight.trend;
    const first = trend[0];
    const last = trend[trend.length - 1];
    if (!first || !last || trend.length < 2) return null;
    const span = Math.max(1, daysBetween(first.date, last.date));
    const inRange = weight.observations.filter((o) => o.local_date >= first.date && o.local_date <= last.date);
    const [lo, hi] = extent([...trend.flatMap((t) => [t.value, t.ci95_low, t.ci95_high]), ...inRange.map((o) => o.value)], 0.1, 1.2);
    const loDisp = kgToDisplay(displayToKg(lo, weight.unit), unit);
    const hiDisp = kgToDisplay(displayToKg(hi, weight.unit), unit);
    const ticks = niceTicks(loDisp, hiDisp, compact ? 3 : 4);
    const maxTickChars = Math.max(3, ...ticks.map((t) => fmtTrim(t, 1).length));
    const pad = {
      l: Math.max(compact ? 44 : 52, maxTickChars * 7 + 14),
      r: compact ? 14 : 20,
      t: 18,
      b: 32,
    };
    const x = (date: string) => pad.l + (daysBetween(first.date, date) / span) * (W - pad.l - pad.r);
    const y = linear([lo, hi], [H - pad.b, pad.t]);
    const tickY = linear([loDisp, hiDisp], [H - pad.b, pad.t]);
    const ewmaBy = new Map((weight.ewma ?? []).map((e) => [e.date, e.value]));
    const obsBy = new Map<string, (typeof inRange)[number][]>();
    for (const o of inRange) obsBy.set(o.local_date, [...(obsBy.get(o.local_date) ?? []), o]);
    return { x, y, tickY, ticks, pad, lo, hi, trend, inRange, ewmaBy, obsBy, first, last, span };
  }, [weight, W, H, compact, unit]);

  if (!model) {
    return (
      <div ref={wrapRef}>
        <EmptyState
          title="Two weigh-ins start a trend"
          art={<TideMascot stage="steady" mood="idle" size={88} />}
          action={
            onOpenLog ? (
              <button type="button" className="btn btn-primary btn-sm tactile" onClick={onOpenLog}>
                <Plus size={14} /> Log measurement
              </button>
            ) : undefined
          }
        >
          Log your weight or backfill a few days to see the smoothed Kalman trend.
        </EmptyState>
      </div>
    );
  }

  const { x, y, tickY, ticks, pad, trend, inRange, ewmaBy, obsBy, first, last, span } = model;
  const xs = trend.map((t) => x(t.date));
  const trendPts = trend.map((t) => ({ x: x(t.date), y: y(t.value) }));
  const trendLine = linePath(trendPts);
  const trendLen = pathLength(trendPts);
  const trendArea = `${trendLine} L ${trendPts[trendPts.length - 1]!.x.toFixed(2)} ${(H - pad.b).toFixed(2)} L ${trendPts[0]!.x.toFixed(2)} ${(H - pad.b).toFixed(2)} Z`;
  const upper = trend.flatMap((t) => (t.ci95_high !== null ? [{ x: x(t.date), y: y(t.ci95_high) }] : []));
  const lower = trend.flatMap((t) => (t.ci95_low !== null ? [{ x: x(t.date), y: y(t.ci95_low) }] : []));
  const ewmaPts = trend.flatMap((t) => {
    const v = ewmaBy.get(t.date);
    return v === undefined ? [] : [{ x: x(t.date), y: y(v) }];
  });

  // Pick X-axis labels with guaranteed pixel clearance so dates never overlap on 390px phones or wide monitors.
  const minXGap = compact ? 68 : 88;
  const xTickIndices: number[] = [];
  const lastIdx = trend.length - 1;
  const lastX = x(trend[lastIdx]!.date);
  let prevX = -Infinity;
  for (let i = 0; i < lastIdx; i++) {
    const cxPos = x(trend[i]!.date);
    if (cxPos - prevX >= minXGap && lastX - cxPos >= minXGap * 0.85) {
      xTickIndices.push(i);
      prevX = cxPos;
    }
  }
  xTickIndices.push(lastIdx);

  const excluded = inRange.filter((o) => o.excluded_from_trend).length;
  const latestObs = inRange[inRange.length - 1] ?? null;
  const rate = weight.rate_per_week;

  return (
    <div ref={wrapRef}>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4 border-b border-line pb-4 @2xl/progress:grid-cols-4">
        <div className="min-w-0">
          <dt className="eyebrow">Trend now</dt>
          <dd className="mt-1.5 text-[22px] font-semibold leading-none text-ink sm:text-[24px]">
            <Num value={display(last.value)} decimals={1} unit={unit} estimated className="num-display" why={`Kalman (${weight.engine_version}) smoothed estimate`} />
          </dd>
          <dd className="mt-1.5 text-[12px] text-ink-3">Smoothed Kalman estimate</dd>
        </div>
        <div className="min-w-0">
          <dt className="eyebrow">Weekly rate</dt>
          <dd className="mt-1.5 text-[22px] font-semibold leading-none text-ink sm:text-[24px]">
            {rate ? <Delta value={displayRate(rate.value)} decimals={2} unit={`${rateUnit}/wk`} /> : <Num value={null} unknownTip="Needs more weigh-ins" />}
          </dd>
          {rate && rate.ci95_low !== null && rate.ci95_high !== null ? (
            <dd className="num mt-1.5 text-[12px] text-ink-3">
              95% CI · {fmtTrim(displayRate(rate.ci95_low), 2)} to {fmtTrim(displayRate(rate.ci95_high), 2)}
            </dd>
          ) : (
            <dd className="mt-1.5 text-[12px] text-ink-3">Rate confidence pending</dd>
          )}
        </div>
        <div className="min-w-0">
          <dt className="eyebrow">Latest scale</dt>
          <dd className="mt-1.5 text-[22px] font-semibold leading-none text-ink sm:text-[24px]">
            <Num value={latestObs ? display(latestObs.value) : null} decimals={1} unit={unit} className="num-display" unknownTip="No weigh-in in range" />
          </dd>
          <dd className="num mt-1.5 text-[12px] text-ink-3">{latestObs ? fmtDate(latestObs.local_date) : 'No weigh-in'}</dd>
        </div>
        <div className="min-w-0">
          <dt className="eyebrow">Readings</dt>
          <dd className="num num-display mt-1.5 text-[22px] font-semibold leading-none text-ink sm:text-[24px]">{inRange.length}</dd>
          <dd className="mt-1.5 text-[12px] text-ink-3">{excluded > 0 ? `${excluded} spike${excluded === 1 ? '' : 's'} excluded` : `${span + 1}-day span`}</dd>
        </div>
      </dl>

      <div className="mt-3 mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[12px] font-semibold text-ink-2">
          <span className="h-[3px] w-3 shrink-0 rounded-[1px] bg-accent" aria-hidden />
          <span>Kalman trend</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Chart layers">
          {LAYERS.map((l) => (
            <button
              key={l.key}
              type="button"
              className="pill !min-h-11 sm:!min-h-[32px] !px-2.5 !text-[12px]"
              data-tone="quiet"
              data-on={on[l.key]}
              aria-pressed={on[l.key]}
              title={l.tip}
              onClick={() => setOn((s) => ({ ...s, [l.key]: !s[l.key] }))}
            >
              <span className={`h-[3px] w-3 shrink-0 rounded-[1px] ${l.swatchClass}`} aria-hidden />
              {l.label}
            </button>
          ))}
        </div>
      </div>

      <div className="w-full">
        <ScrubChart
          width={W}
          height={H}
          xs={xs}
          tipY={8}
          label={`Body weight from ${fmtDate(first.date)} to ${fmtDate(last.date)}: trend ${fmtTrim(display(first.value), 1)} to ${fmtTrim(display(last.value), 1)} ${unit}`}
          tip={(i) => {
            const t = trend[i];
            if (!t) return null;
            const obs = obsBy.get(t.date) ?? [];
            const ew = ewmaBy.get(t.date);
            return (
              <>
                <span className="block text-[10.5px] font-bold uppercase tracking-[0.1em]">{fmtDate(t.date)}</span>
                <span className="num block">
                  Scale{' '}
                  {obs.length > 0 ? `${obs.map((o) => `${fmtTrim(display(o.value), 1)}${o.excluded_from_trend ? ' ✕' : ''}`).join(' · ')} ${unit}` : '—'}
                </span>
                <span className="num block text-[13px] font-semibold">
                  <span className="font-normal">Trend </span>~{fmtTrim(display(t.value), 1)} {unit}
                </span>
                {t.ci95_low !== null && t.ci95_high !== null ? (
                  <span className="num block">
                    95% CI · {fmtTrim(display(t.ci95_low), 1)}–{fmtTrim(display(t.ci95_high), 1)} {unit}
                  </span>
                ) : null}
                {ew !== undefined ? (
                  <span className="num block">
                    EWMA {fmtTrim(display(ew), 1)} {unit}
                  </span>
                ) : null}
                {obs.some((o) => o.excluded_from_trend) ? <span className="mt-0.5 block font-semibold">Spike (excluded from trend)</span> : null}
              </>
            );
          }}
        >
          {(active) => {
            const at = active !== null ? trend[active] : undefined;
            const ax = at ? x(at.date) : 0;
            return (
              <>
                {ticks.map((t) => (
                  <g key={t}>
                    <line x1={pad.l} x2={W - pad.r} y1={tickY(t)} y2={tickY(t)} stroke="var(--line)" strokeWidth={1} strokeDasharray="2 6" />
                    <text x={pad.l - 8} y={tickY(t)} textAnchor="end" dominantBaseline="central" fontSize={11} fontFamily="var(--font-sans)" className="tabular-nums" fill="var(--ink-3)">
                      {fmtTrim(t, 1)}
                    </text>
                  </g>
                ))}
                {xTickIndices.map((idx) => {
                  const t = trend[idx]!;
                  const isFirst = idx === 0;
                  const isLast = idx === lastIdx;
                  return (
                    <text
                      key={t.date}
                      x={x(t.date)}
                      y={H - 8}
                      textAnchor={isLast ? 'end' : isFirst ? 'start' : 'middle'}
                      fontSize={11}
                      fontFamily="var(--font-sans)"
                      className="tabular-nums"
                      fill="var(--ink-3)"
                    >
                      {fmtDate(t.date, { weekday: false })}
                    </text>
                  );
                })}
                <path d={trendArea} fill="var(--accent)" fillOpacity={0.08} />
                {on.band && upper.length === trend.length && lower.length === trend.length ? (
                  <g>
                    <path d={bandPath(upper, lower)} fill="var(--gold)" fillOpacity={0.14} />
                    <path d={linePath(upper)} fill="none" stroke="var(--gold)" strokeOpacity={0.45} strokeWidth={1} strokeDasharray="3 4" />
                    <path d={linePath(lower)} fill="none" stroke="var(--gold)" strokeOpacity={0.45} strokeWidth={1} strokeDasharray="3 4" />
                  </g>
                ) : null}
                {on.ewma && ewmaPts.length > 1 ? (
                  <path d={linePath(ewmaPts)} fill="none" stroke="var(--coral)" strokeWidth={1.75} strokeDasharray="5 4" strokeLinecap="round" />
                ) : null}
                <path
                  className="arc-draw"
                  d={trendLine}
                  fill="none"
                  stroke="var(--accent)"
                  strokeWidth={2.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeDasharray={`${trendLen} ${trendLen}`}
                  strokeDashoffset={0}
                  style={{ ['--len' as string]: trendLen } as CSSProperties}
                />
                {on.raw
                  ? inRange.map((o) => {
                      const ox = x(o.local_date);
                      const oy = y(o.value);
                      const hot = at?.date === o.local_date;
                      return o.excluded_from_trend ? (
                        <g key={o.measured_at} stroke="var(--coral)" strokeWidth={1.9} strokeLinecap="round">
                          <line x1={ox - 4} y1={oy - 4} x2={ox + 4} y2={oy + 4} />
                          <line x1={ox - 4} y1={oy + 4} x2={ox + 4} y2={oy - 4} />
                        </g>
                      ) : (
                        <rect
                          key={o.measured_at}
                          x={ox - 3}
                          y={oy - 3}
                          width={6}
                          height={6}
                          rx={1}
                          fill={hot ? 'var(--ink)' : 'var(--elevated)'}
                          stroke={hot ? 'var(--ink)' : 'var(--ink-2)'}
                          strokeWidth={1.5}
                        />
                      );
                    })
                  : null}
                {at ? (
                  <g>
                    <line x1={ax} x2={ax} y1={pad.t} y2={H - pad.b} stroke="var(--ink)" strokeWidth={1} strokeDasharray="2 3" opacity={0.35} />
                    <rect x={ax - 4} y={y(at.value) - 4} width={8} height={8} rx={1.5} fill="var(--accent)" stroke="var(--bg)" strokeWidth={2} />
                  </g>
                ) : null}
              </>
            );
          }}
        </ScrubChart>
      </div>
    </div>
  );
}
