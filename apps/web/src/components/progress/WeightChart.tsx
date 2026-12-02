'use client';

import { Plus } from 'lucide-react';
import { useId, useMemo, useState, type CSSProperties } from 'react';
import type { ProgressOverviewDto } from '../../lib/client/api';
import { useUnits, displayToKg, kgToDisplay, weightDeltaUnit } from '../../lib/client/units';
import { daysBetween, fmtDate, fmtTrim } from '../../lib/client/format';
import { bandPath, extent, linear, linePath, niceTicks } from '../../lib/client/geometry';
import { pathLength, ScrubChart, useContainerWidth } from '../charts/Scrub';
import { Delta, Num } from '../ui/Num';
import { EmptyState } from '../ui/kit';

type Layer = 'band' | 'ewma' | 'raw';

const LAYERS: { key: Layer; label: string; tip: string }[] = [
  { key: 'band', label: '95% CI', tip: 'Kalman 95% confidence interval' },
  { key: 'ewma', label: 'EWMA', tip: 'Exponentially-weighted average' },
  { key: 'raw', label: 'Weigh-ins', tip: 'Raw scale readings' },
];

/**
 * Responsive weight chart: Kalman trend + confidence band + soft gradient wash + EWMA + raw weigh-ins.
 * Matches viewBox width 1:1 to measured CSS pixels so labels stay crisp and dots remain circular on phones.
 */
export function WeightChart({ weight, onOpenLog }: { weight: ProgressOverviewDto['weight']; onOpenLog?: () => void }) {
  const gradId = useId();
  const [wrapRef, measuredW] = useContainerWidth<HTMLDivElement>(880);
  const [on, setOn] = useState<Record<Layer, boolean>>({ band: true, ewma: true, raw: true });
  const units = useUnits();
  const unit = units.body_weight_unit;
  const display = (value: number) => kgToDisplay(displayToKg(value, weight.unit), unit);
  const rateUnit = weightDeltaUnit(units);
  const displayRate = (value: number) => kgToDisplay(displayToKg(value, weight.unit), rateUnit);

  const W = Math.max(280, measuredW);
  const compact = W < 440;
  const H = compact ? 230 : W < 700 ? 280 : 336;
  const pad = { l: compact ? 40 : 48, r: compact ? 12 : 18, t: 16, b: 30 };

  const model = useMemo(() => {
    const trend = weight.trend;
    const first = trend[0];
    const last = trend[trend.length - 1];
    if (!first || !last || trend.length < 2) return null;
    const span = Math.max(1, daysBetween(first.date, last.date));
    const x = (date: string) => pad.l + (daysBetween(first.date, date) / span) * (W - pad.l - pad.r);
    const inRange = weight.observations.filter((o) => o.local_date >= first.date && o.local_date <= last.date);
    const [lo, hi] = extent([...trend.flatMap((t) => [t.value, t.ci95_low, t.ci95_high]), ...inRange.map((o) => o.value)], 0.1, 1.2);
    const y = linear([lo, hi], [H - pad.b, pad.t]);
    const ewmaBy = new Map((weight.ewma ?? []).map((e) => [e.date, e.value]));
    const obsBy = new Map<string, (typeof inRange)[number][]>();
    for (const o of inRange) obsBy.set(o.local_date, [...(obsBy.get(o.local_date) ?? []), o]);
    return { x, y, lo, hi, trend, inRange, ewmaBy, obsBy, first, last, span };
  }, [weight, W, H, pad.l, pad.r, pad.t, pad.b]);

  if (!model) {
    return (
      <EmptyState
        title="Two weigh-ins start a trend"
        action={
          onOpenLog ? (
            <button type="button" className="btn btn-primary btn-sm tactile" onClick={onOpenLog}>
              <Plus size={14} /> Log measurement
            </button>
          ) : undefined
        }
      >
        Log your weight or backfill a few days to see the Kalman trend.
      </EmptyState>
    );
  }

  const { x, y, trend, inRange, ewmaBy, obsBy, first, last, span } = model;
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
  const ticks = niceTicks(display(model.lo), display(model.hi), compact ? 3 : 4);
  const tickY = linear([display(model.lo), display(model.hi)], [H - pad.b, pad.t]);
  const maxXTicks = W < 400 ? 4 : W < 640 ? 5 : 7;
  const xTickEvery = Math.max(1, Math.ceil(trend.length / maxXTicks));
  const excluded = inRange.filter((o) => o.excluded_from_trend).length;
  const latestObs = inRange[inRange.length - 1] ?? null;
  const rate = weight.rate_per_week;

  return (
    <div>
      <div className="mb-3 space-y-4">
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div>
            <dt className="eyebrow !text-[10px]">Trend now</dt>
            <dd className="mt-1 text-[20px] font-semibold leading-none text-ink sm:text-[22px]">
              <Num value={display(last.value)} decimals={1} unit={unit} estimated why={`Kalman (${weight.engine_version}) smoothed estimate`} />
            </dd>
          </div>
          <div>
            <dt className="eyebrow !text-[10px]">Rate</dt>
            <dd className="mt-1 text-[20px] font-semibold leading-none text-ink sm:text-[22px]">
              {rate ? <Delta value={displayRate(rate.value)} decimals={2} unit={`${rateUnit}/wk`} /> : <Num value={null} unknownTip="Needs more weigh-ins" />}
            </dd>
            {rate && rate.ci95_low !== null && rate.ci95_high !== null ? (
              <dd className="num mt-1 text-[11px] text-ink-3">
                95% CI · {fmtTrim(displayRate(rate.ci95_low), 2)} to {fmtTrim(displayRate(rate.ci95_high), 2)} {rateUnit}/wk
              </dd>
            ) : null}
          </div>
          <div>
            <dt className="eyebrow !text-[10px]">Latest scale</dt>
            <dd className="mt-1 text-[20px] font-semibold leading-none text-ink sm:text-[22px]">
              <Num value={latestObs ? display(latestObs.value) : null} decimals={1} unit={unit} unknownTip="No weigh-in in range" />
            </dd>
            {latestObs ? <dd className="mt-1 text-[11px] text-ink-3">{fmtDate(latestObs.local_date)}</dd> : null}
          </div>
          <div>
            <dt className="eyebrow !text-[10px]">Readings</dt>
            <dd className="num mt-1 text-[20px] font-semibold leading-none text-ink sm:text-[22px]">{inRange.length}</dd>
            <dd className="mt-1 text-[11px] text-ink-3">{excluded > 0 ? `${excluded} spike${excluded === 1 ? '' : 's'} excluded` : `${span + 1}d span`}</dd>
          </div>
        </dl>

        <div className="flex flex-wrap items-center gap-1.5 border-t border-line pt-3" role="group" aria-label="Chart layers">
          {LAYERS.map((l) => (
            <button
              key={l.key}
              type="button"
              className="pill !min-h-11 sm:!min-h-[34px] !px-3 !text-[12px]"
              data-tone="quiet"
              data-on={on[l.key]}
              aria-pressed={on[l.key]}
              title={l.tip}
              onClick={() => setOn((s) => ({ ...s, [l.key]: !s[l.key] }))}
            >
              <Swatch kind={l.key} /> {l.label}
            </button>
          ))}
        </div>
      </div>

      <div ref={wrapRef} className="w-full">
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
                {obs.some((o) => o.excluded_from_trend) ? <span className="mt-0.5 block font-semibold">Spike — excluded from trend</span> : null}
              </>
            );
          }}
        >
          {(active) => {
            const at = active !== null ? trend[active] : undefined;
            const ax = at ? x(at.date) : 0;
            return (
              <>
                <defs>
                  <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.16" />
                    <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
                  </linearGradient>
                </defs>
                {ticks.map((t) => (
                  <g key={t}>
                    <line x1={pad.l} x2={W - pad.r} y1={tickY(t)} y2={tickY(t)} stroke="var(--line)" strokeWidth={1} strokeDasharray="2 6" />
                    <text x={pad.l - 7} y={tickY(t)} textAnchor="end" dominantBaseline="central" fontSize={11} fontFamily="var(--font-sans)" className="tabular-nums" fill="var(--ink-3)">
                      {fmtTrim(t, 2)}
                    </text>
                  </g>
                ))}
                {trend.map((t, i) => {
                  const isLast = i === trend.length - 1;
                  const show = isLast || (i % xTickEvery === 0 && trend.length - 1 - i >= xTickEvery * 0.6);
                  return show ? (
                    <text key={t.date} x={x(t.date)} y={H - 8} textAnchor={isLast ? 'end' : i === 0 ? 'start' : 'middle'} fontSize={11} fontFamily="var(--font-sans)" className="tabular-nums" fill="var(--ink-3)">
                      {fmtDate(t.date, { weekday: false })}
                    </text>
                  ) : null;
                })}
                <path d={trendArea} fill={`url(#${gradId})`} />
                {on.band && upper.length === trend.length && lower.length === trend.length ? <path d={bandPath(upper, lower)} fill="var(--accent)" opacity={0.12} /> : null}
                {on.ewma && ewmaPts.length > 1 ? <path d={linePath(ewmaPts)} fill="none" stroke="var(--cobalt)" strokeWidth={1.6} strokeDasharray="5 5" strokeLinecap="round" /> : null}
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
                        <g key={o.measured_at} stroke="var(--attn)" strokeWidth={1.9} strokeLinecap="round">
                          <line x1={ox - 4} y1={oy - 4} x2={ox + 4} y2={oy + 4} />
                          <line x1={ox - 4} y1={oy + 4} x2={ox + 4} y2={oy - 4} />
                        </g>
                      ) : (
                        <g key={o.measured_at}>
                          {hot ? <circle cx={ox} cy={oy} r={7.5} fill="var(--ink)" opacity={0.14} /> : null}
                          <circle cx={ox} cy={oy} r={compact ? 2.8 : 3.3} fill="var(--bg)" stroke={hot ? 'var(--ink)' : 'var(--ink-2)'} strokeWidth={1.5} />
                        </g>
                      );
                    })
                  : null}
                {at ? (
                  <g>
                    <line x1={ax} x2={ax} y1={pad.t} y2={H - pad.b} stroke="var(--ink)" strokeWidth={1} opacity={0.35} />
                    <circle cx={ax} cy={y(at.value)} r={10} fill="var(--accent)" opacity={0.2} />
                    <circle cx={ax} cy={y(at.value)} r={4.8} fill="var(--accent)" stroke="var(--bg)" strokeWidth={2} />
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

function Swatch({ kind }: { kind: Layer }) {
  return (
    <svg width={18} height={10} viewBox="0 0 18 10" aria-hidden>
      {kind === 'band' ? <rect x={0} y={1} width={18} height={8} rx={2} fill="var(--accent)" opacity={0.3} /> : null}
      {kind === 'ewma' ? <line x1={1} x2={17} y1={5} y2={5} stroke="var(--cobalt)" strokeWidth={2} strokeDasharray="4 3" strokeLinecap="round" /> : null}
      {kind === 'raw' ? <circle cx={9} cy={5} r={3.2} fill="none" stroke="currentColor" strokeWidth={1.6} /> : null}
    </svg>
  );
}
