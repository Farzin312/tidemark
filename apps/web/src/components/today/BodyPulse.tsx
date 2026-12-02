'use client';

import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import type { ProgressOverviewDto, TodayDashboardDto } from '@cadence/contracts';
import { addDays, daysBetween, fmtDate, fmtTrim } from '../../lib/client/format';
import type { ApiState } from '../../lib/client/hooks';
import { fromKg } from '../../lib/client/training-math';
import { energyValue, useUnits } from '../../lib/client/units';
import { Spark } from '../charts/Spark';
import { useCoach } from '../coach/CoachProvider';
import { IconScaleWave, IconSpark } from '../ui/CadenceIcons';
import { Delta, Num } from '../ui/Num';
import { LoadError, Skeleton } from '../ui/kit';

const TDEE_METHOD: Record<string, string> = {
  cold_start_mifflin: 'Starting estimate (Mifflin-St Jeor)',
  blended: 'Blend of starting estimate and your data',
  energy_balance: 'From your intake and weight trend',
};

/**
 * Body pulse: raw weigh-ins against the smoothed trend, plus the expenditure estimate. Frameless: the page
 * decides whether it sits in a card.
 */
export function BodyPulse({ body, progress, className }: { body: TodayDashboardDto['body'] | null; progress: ApiState<ProgressOverviewDto>; className?: string }) {
  const coach = useCoach();
  const units = useUnits();
  const p = progress.data;
  const unit = p?.weight.unit ?? 'kg';
  const conv = (kg: number | null) => (kg === null ? null : fromKg(kg, unit));

  const series = buildSeries(p);
  const trendNow = p?.weight.trend.at(-1)?.value ?? conv(body?.trend_kg ?? null);
  const latest = p?.weight.observations.at(-1) ?? null;
  const latestValue = latest?.value ?? conv(body?.latest_weigh_in?.value_kg ?? null);
  const latestDate = latest?.local_date ?? body?.latest_weigh_in?.local_date ?? null;
  const rate = p?.weight.rate_per_week?.value ?? conv(body?.rate_per_week_kg ?? null);
  const tdee = p?.tdee ?? null;

  const askWhy = () => {
    coach.setMode('tdee');
    coach.runInstrument('tdee_math');
  };

  return (
    <div className={className}>
      <div className="grid grid-cols-[1fr_auto] items-start gap-4">
        <div className="min-w-0">
          <p className="eyebrow flex items-center gap-1.5">
            <IconScaleWave size={14} tone="cobalt" strokeWidth={1.8} className="text-cobalt-ink" /> Trend weight
          </p>
          <p className="mt-1.5 text-[32px] font-medium leading-none tracking-[-0.04em] text-ink sm:text-[38px]">
            <Num value={trendNow} decimals={1} unit={unit} estimated why="Smoothed trend (estimate)" unknownTip="Appears after your first weigh-in" className="num-display" />
          </p>
          <p className="mt-2 text-[12.5px] text-ink-3">
            Scale <Num value={latestValue} decimals={1} unit={unit} unknownTip="No weigh-in yet" />
            {latestDate ? <span> · {fmtDate(latestDate)}</span> : null}
            <span className="mx-1.5">·</span>
            <Delta value={rate} decimals={2} unit={`${unit}/wk`} />
          </p>
        </div>
        <div className="text-right">
          <p className="eyebrow">Expenditure</p>
          <p className="mt-1.5 text-[22px] sm:text-[26px] font-medium leading-none tracking-[-0.03em] text-ink">
            {progress.initial ? (
              <Skeleton className="inline-block h-7 w-28" />
            ) : (
              <Num
                value={energyValue(tdee?.estimate_kcal ?? null, units)}
                unit={units.energy_unit}
                estimated
                why={tdee ? (TDEE_METHOD[tdee.method] ?? 'Adaptive estimate') : undefined}
                unknownTip="Needs a profile or two weeks of data"
              />
            )}
          </p>
          <button type="button" className="btn btn-quiet btn-sm -mr-2 mt-1.5 max-w-full" onClick={askWhy}>
            <IconSpark size={15} /> <span className="truncate">Explain</span>
          </button>
        </div>
      </div>

      <div className="mt-5">
        {progress.error && !p ? (
          <LoadError error={progress.error} what="the weight trend" onRetry={progress.reload} compact />
        ) : progress.initial ? (
          <Skeleton className="h-[72px] w-full" />
        ) : (
          <>
            <Spark
              trend={series.trend}
              raw={series.raw}
              height={72}
              label={`Trend weight over ${series.trend.length} days`}
              tip={(i) => {
                const t = series.trend[i] ?? null;
                const r = series.raw[i] ?? null;
                return (
                  <>
                    <span className="block text-[12px] font-bold uppercase tracking-[0.1em]">{series.from ? fmtDate(addDays(series.from, i)) : ''}</span>
                    <span className="num block">
                      {t !== null ? `~${fmtTrim(t, 1)} ${unit}` : '—'} · {r !== null ? `scale ${fmtTrim(r, 1)}` : 'no weigh-in'}
                    </span>
                  </>
                );
              }}
            />
            <div className="mt-2 flex items-center justify-between text-[12px] text-ink-3">
              <span className="num">{series.from ? fmtDate(series.from, { weekday: false }) : ''}</span>
              <span className="num">{series.to ? fmtDate(series.to, { weekday: false }) : ''}</span>
            </div>
            <ul className="mt-2 flex flex-col gap-1 text-[12px] text-ink-3 min-[400px]:flex-row min-[400px]:gap-4">
              <li className="flex items-center gap-1.5">
                <span className="h-[2px] w-4 rounded bg-accent" aria-hidden /> Trend
              </li>
              <li className="flex items-center gap-1.5">
                <span className="h-2 w-2 rotate-45 rounded-[1px] border border-ink-3" aria-hidden /> Scale
              </li>
            </ul>
          </>
        )}
      </div>
      <Link href="/progress" className="link-target mt-3 text-[12.5px] font-semibold text-ink-2 hover:text-ink">
        Progress &amp; TDEE <ArrowRight size={13} aria-hidden />
      </Link>
    </div>
  );
}

function buildSeries(p: ProgressOverviewDto | null): { trend: (number | null)[]; raw: (number | null)[]; from: string | null; to: string | null } {
  if (!p) return { trend: [], raw: [], from: null, to: null };
  const from = p.range.from;
  const to = p.range.to;
  const n = Math.max(1, daysBetween(from, to) + 1);
  const trendBy = new Map(p.weight.trend.map((t) => [t.date, t.value]));
  const rawBy = new Map(p.weight.observations.map((o) => [o.local_date, o.value]));
  const trend: (number | null)[] = [];
  const raw: (number | null)[] = [];
  for (let i = 0; i < n; i++) {
    const d = addDays(from, i);
    trend.push(trendBy.get(d) ?? null);
    raw.push(rawBy.get(d) ?? null);
  }
  // Start the chart at the first day with a reading, so a short history doesn't leave an empty left third.
  const first = trend.findIndex((t, i) => t !== null || raw[i] !== null);
  if (first <= 0) return { trend, raw, from, to };
  return { trend: trend.slice(first), raw: raw.slice(first), from: addDays(from, first), to };
}
