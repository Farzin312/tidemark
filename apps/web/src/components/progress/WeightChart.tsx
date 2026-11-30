'use client';

import { useMemo, useState } from 'react';
import type { ProgressOverviewDto } from '../../lib/client/api';
import { daysBetween, fmtDate, fmtTrim } from '../../lib/client/format';
import { bandPath, extent, linear, linePath, niceTicks } from '../../lib/client/geometry';
import { ScrubChart } from '../charts/Scrub';
import { Delta, Num } from '../ui/Num';
import { cx, EmptyState } from '../ui/kit';

type Layer = 'band' | 'ewma' | 'raw';

const LAYERS: { key: Layer; label: string; tip: string }[] = [
  { key: 'band', label: '95 % band', tip: 'Where the filter thinks your true weight sits, 19 times out of 20' },
  { key: 'ewma', label: 'EWMA', tip: 'A plain exponentially-weighted average, drawn for comparison' },
  { key: 'raw', label: 'Weigh-ins', tip: 'Every reading exactly as logged' },
];

/**
 * Full-width weight chart: the Kalman trend with its confidence band, the EWMA for comparison, and every raw
 * weigh-in. Readings the filter set aside as spikes are drawn as crosses — still visible, never deleted.
 */
export function WeightChart({ weight }: { weight: ProgressOverviewDto['weight'] }) {
  const [on, setOn] = useState<Record<Layer, boolean>>({ band: true, ewma: true, raw: true });
  const unit = weight.unit;

  const model = useMemo(() => {
    const trend = weight.trend;
    const first = trend[0];
    const last = trend[trend.length - 1];
    if (!first || !last || trend.length < 2) return null;
    const W = 1000;
    const H = 360;
    const pad = { l: 48, r: 18, t: 18, b: 32 };
    const span = Math.max(1, daysBetween(first.date, last.date));
    const x = (date: string) => pad.l + (daysBetween(first.date, date) / span) * (W - pad.l - pad.r);
    const inRange = weight.observations.filter((o) => o.local_date >= first.date && o.local_date <= last.date);
    const [lo, hi] = extent([...trend.flatMap((t) => [t.value, t.ci95_low, t.ci95_high]), ...inRange.map((o) => o.value)], 0.1, 1.2);
    const y = linear([lo, hi], [H - pad.b, pad.t]);
    const ewmaBy = new Map((weight.ewma ?? []).map((e) => [e.date, e.value]));
    const obsBy = new Map<string, (typeof inRange)[number][]>();
    for (const o of inRange) obsBy.set(o.local_date, [...(obsBy.get(o.local_date) ?? []), o]);
    return { W, H, pad, x, y, lo, hi, trend, inRange, ewmaBy, obsBy, first, last, span };
  }, [weight]);

  if (!model) {
    return (
      <EmptyState title="Two weigh-ins start a trend">
        Log your weight in the bar above — “Weight 77.8kg” — or backfill a few days below. The line appears as soon as there are two readings.
      </EmptyState>
    );
  }

  const { W, H, pad, x, y, trend, inRange, ewmaBy, obsBy, first, last, span } = model;
  const xs = trend.map((t) => x(t.date));
  const trendPts = trend.map((t) => ({ x: x(t.date), y: y(t.value) }));
  const upper = trend.flatMap((t) => (t.ci95_high !== null ? [{ x: x(t.date), y: y(t.ci95_high) }] : []));
  const lower = trend.flatMap((t) => (t.ci95_low !== null ? [{ x: x(t.date), y: y(t.ci95_low) }] : []));
  const ewmaPts = trend.flatMap((t) => {
    const v = ewmaBy.get(t.date);
    return v === undefined ? [] : [{ x: x(t.date), y: y(v) }];
  });
  const ticks = niceTicks(model.lo, model.hi, 4);
  const xTickEvery = Math.max(1, Math.ceil(trend.length / 7));
  const excluded = inRange.filter((o) => o.excluded_from_trend).length;
  const latestObs = inRange[inRange.length - 1] ?? null;
  const rate = weight.rate_per_week;

  return (
    <div className="panel px-3 py-4 sm:px-5 sm:py-5">
      <dl className="mb-4 flex flex-wrap items-end gap-x-9 gap-y-3 px-1">
        <div>
          <dt className="eyebrow !text-[10px]">Trend now</dt>
          <dd className="mt-1 text-[38px] font-semibold leading-none text-ink">
            <Num value={last.value} decimals={1} unit={unit} estimated why="Kalman-filtered estimate of your true weight — smoother than any single weigh-in" />
          </dd>
        </div>
        <div>
          <dt className="eyebrow !text-[10px]">Rate</dt>
          <dd className="mt-1 text-[22px] font-semibold leading-none text-ink">
            {rate ? <Delta value={rate.value} decimals={2} unit={rate.unit || `${unit}/week`} /> : <Num value={null} unknownTip="Needs more weigh-ins to estimate a rate" />}
          </dd>
          {rate && rate.ci95_low !== null && rate.ci95_high !== null ? (
            <dd className="num mt-1 text-[11px] text-ink-3">
              95 % {fmtTrim(rate.ci95_low, 2)} to {fmtTrim(rate.ci95_high, 2)}
            </dd>
          ) : null}
        </div>
        <div>
          <dt className="eyebrow !text-[10px]">Latest weigh-in</dt>
          <dd className="mt-1 text-[22px] font-semibold leading-none text-ink">
            <Num value={latestObs?.value ?? null} decimals={1} unit={unit} unknownTip="No weigh-in in this range" />
          </dd>
          {latestObs ? <dd className="mt-1 text-[11px] text-ink-3">{fmtDate(latestObs.local_date)}</dd> : null}
        </div>
        <div>
          <dt className="eyebrow !text-[10px]">Readings</dt>
          <dd className="num mt-1 text-[22px] font-semibold leading-none text-ink">{inRange.length}</dd>
          <dd className="mt-1 text-[11px] text-ink-3">{excluded > 0 ? `${excluded} set aside as spikes` : `across ${span + 1} days`}</dd>
        </div>
        <div className="ml-auto flex flex-wrap gap-1.5" role="group" aria-label="Chart layers">
          {LAYERS.map((l) => (
            <button key={l.key} type="button" className="pill !min-h-[26px] !px-2.5 !text-[11.5px]" data-on={on[l.key]} aria-pressed={on[l.key]} title={l.tip} onClick={() => setOn((s) => ({ ...s, [l.key]: !s[l.key] }))}>
              <Swatch kind={l.key} /> {l.label}
            </button>
          ))}
        </div>
      </dl>

      <ScrubChart
        width={W}
        height={H}
        xs={xs}
        tipY={8}
        label={`Body weight from ${fmtDate(first.date)} to ${fmtDate(last.date)}: trend ${fmtTrim(first.value, 1)} to ${fmtTrim(last.value, 1)} ${unit}`}
        tip={(i) => {
          const t = trend[i];
          if (!t) return null;
          const obs = obsBy.get(t.date) ?? [];
          const ew = ewmaBy.get(t.date);
          return (
            <>
              <span className="block text-[10.5px] font-bold uppercase tracking-[0.1em] opacity-70">{fmtDate(t.date)}</span>
              <span className="num block">
                <span className="opacity-70">Raw </span>
                {obs.length > 0 ? obs.map((o) => `${fmtTrim(o.value, 1)}${o.excluded_from_trend ? ' ✕' : ''}`).join(' · ') + ` ${unit}` : 'no weigh-in'}
              </span>
              <span className="num block text-[13px] font-semibold">
                <span className="font-normal opacity-70">Trend </span>~{fmtTrim(t.value, 1)} {unit}
              </span>
              {t.ci95_low !== null && t.ci95_high !== null ? (
                <span className="num block opacity-80">
                  95 % {fmtTrim(t.ci95_low, 1)}–{fmtTrim(t.ci95_high, 1)}
                </span>
              ) : null}
              {ew !== undefined ? (
                <span className="num block opacity-80">
                  EWMA {fmtTrim(ew, 1)} {unit}
                </span>
              ) : null}
              {obs.some((o) => o.excluded_from_trend) ? <span className="mt-0.5 block font-semibold">Spike — kept on record, left out of the trend</span> : null}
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
                  <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="var(--line)" strokeWidth={1} strokeDasharray="2 6" />
                  <text x={pad.l - 9} y={y(t)} textAnchor="end" dominantBaseline="central" fontSize={12} fontFamily="var(--font-mono)" fill="var(--ink-3)">
                    {fmtTrim(t, 1)}
                  </text>
                </g>
              ))}
              {trend.map((t, i) => {
                const isLast = i === trend.length - 1;
                // Regular ticks, minus any that would collide with the always-shown final date.
                const show = isLast || (i % xTickEvery === 0 && trend.length - 1 - i >= xTickEvery * 0.6);
                return show ? (
                  <text key={t.date} x={x(t.date)} y={H - 9} textAnchor={isLast ? 'end' : i === 0 ? 'start' : 'middle'} fontSize={11.5} fontFamily="var(--font-mono)" fill="var(--ink-3)">
                    {fmtDate(t.date, { weekday: false })}
                  </text>
                ) : null;
              })}
              {on.band && upper.length === trend.length && lower.length === trend.length ? <path d={bandPath(upper, lower)} fill="var(--accent)" opacity={0.13} /> : null}
              {on.ewma && ewmaPts.length > 1 ? <path d={linePath(ewmaPts)} fill="none" stroke="var(--cobalt)" strokeWidth={1.8} strokeDasharray="5 5" strokeLinecap="round" /> : null}
              <path d={linePath(trendPts)} fill="none" stroke="var(--accent)" strokeWidth={2.8} strokeLinecap="round" strokeLinejoin="round" />
              {on.raw
                ? inRange.map((o) => {
                    const ox = x(o.local_date);
                    const oy = y(o.value);
                    const hot = at?.date === o.local_date;
                    return o.excluded_from_trend ? (
                      <g key={o.measured_at} stroke="var(--attn)" strokeWidth={2} strokeLinecap="round">
                        <line x1={ox - 4.5} y1={oy - 4.5} x2={ox + 4.5} y2={oy + 4.5} />
                        <line x1={ox - 4.5} y1={oy + 4.5} x2={ox + 4.5} y2={oy - 4.5} />
                      </g>
                    ) : (
                      <circle key={o.measured_at} cx={ox} cy={oy} r={hot ? 5.5 : 3.6} fill="var(--bg)" stroke="var(--ink-2)" strokeWidth={1.6} style={{ transition: 'r 160ms var(--ease-bounce)' }} />
                    );
                  })
                : null}
              {at ? (
                <g>
                  <line x1={ax} x2={ax} y1={pad.t} y2={H - pad.b} stroke="var(--ink)" strokeWidth={1} opacity={0.45} />
                  <circle cx={ax} cy={y(at.value)} r={6} fill="var(--accent)" stroke="var(--bg)" strokeWidth={2.5} />
                </g>
              ) : null}
            </>
          );
        }}
      </ScrubChart>

      <p className={cx('mt-3 px-1 text-[11.5px] leading-snug text-ink-3')}>
        The solid line is an estimate, not a measurement: a Kalman filter ({weight.engine_version}) over your weigh-ins. A day with no reading shows no dot — the trend carries through it rather than inventing a value.
      </p>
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
