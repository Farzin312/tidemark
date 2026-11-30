'use client';

import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import type { ProgressOverviewDto, TodayDashboardDto } from '@cadence/contracts';
import { addDays, daysBetween, fmtDate, fmtTrim } from '../../lib/client/format';
import type { ApiState } from '../../lib/client/hooks';
import { fromKg } from '../../lib/client/training-math';
import { Spark } from '../charts/Spark';
import { useCoach } from '../coach/CoachProvider';
import { IconSpark } from '../ui/CadenceIcons';
import { Delta, Num } from '../ui/Num';
import { LoadError, Skeleton } from '../ui/kit';

const TDEE_METHOD: Record<string, string> = {
  cold_start_mifflin: 'Cold start — Mifflin-St Jeor prior, not yet fitted to your data',
  blended: 'Blended — prior mixed with your intake and trend slope',
  energy_balance: 'Energy balance — mean intake minus 7,700 kcal × trend slope',
};

/** Body & TDEE Pulse: raw weigh-ins (hollow dots) against the Kalman trend, plus the expenditure estimate. */
export function BodyPulse({ body, progress }: { body: TodayDashboardDto['body'] | null; progress: ApiState<ProgressOverviewDto> }) {
  const coach = useCoach();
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
    <div className="panel px-5 py-5 sm:px-6">
      <div className="grid gap-5 sm:grid-cols-[1fr_auto] sm:items-start">
        <div className="min-w-0">
          <p className="eyebrow">Trend weight</p>
          <p className="mt-1.5 text-[38px] font-medium leading-none tracking-[-0.04em] text-ink">
            <Num value={trendNow} decimals={1} unit={unit} estimated why="Kalman-filtered trend — the day-to-day noise is taken out. An estimate, not a measurement." unknownTip="No trend yet — it appears after your first weigh-in" />
          </p>
          <p className="mt-2 text-[12.5px] text-ink-3">
            Last weigh-in <Num value={latestValue} decimals={1} unit={unit} unknownTip="No weigh-in recorded yet" />
            {latestDate ? <span> · {fmtDate(latestDate)}</span> : null}
            <span className="mx-1.5">·</span>
            <Delta value={rate} decimals={2} unit={`${unit}/wk`} />
          </p>
        </div>
        <div className="sm:text-right">
          <p className="eyebrow">Expenditure</p>
          <p className="mt-1.5 text-[26px] font-medium leading-none tracking-[-0.03em] text-ink">
            {progress.initial ? (
              <Skeleton className="inline-block h-7 w-28" />
            ) : (
              <Num
                value={tdee?.estimate_kcal ?? null}
                unit="kcal"
                estimated
                why={tdee ? (TDEE_METHOD[tdee.method] ?? 'Adaptive estimate') : undefined}
                unknownTip="No expenditure estimate yet — it needs a profile or two weeks of intake and weigh-ins"
              />
            )}
          </p>
          <button type="button" className="btn btn-sm mt-2.5" onClick={askWhy}>
            <IconSpark size={15} /> Ask Coach why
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
                    <span className="block text-[10.5px] font-bold uppercase tracking-[0.1em] opacity-70">{series.from ? fmtDate(addDays(series.from, i)) : ''}</span>
                    <span className="num block">
                      {t !== null ? `trend ~${fmtTrim(t, 1)} ${unit}` : 'no trend yet'} · {r !== null ? `scale ${fmtTrim(r, 1)}` : 'no weigh-in'}
                    </span>
                  </>
                );
              }}
            />
            <div className="mt-2 flex items-center justify-between text-[11px] text-ink-3">
              <span className="num">{series.from ? fmtDate(series.from, { weekday: false }) : ''}</span>
              <span className="flex items-center gap-4">
                <span className="flex items-center gap-1.5">
                  <span className="h-[2px] w-4 rounded bg-accent" aria-hidden /> Kalman trend
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full border border-ink-3" aria-hidden /> Raw scale
                </span>
              </span>
              <span className="num">{series.to ? fmtDate(series.to, { weekday: false }) : ''}</span>
            </div>
          </>
        )}
      </div>
      <Link href="/progress" className="mt-4 inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-ink-2 hover:text-ink">
        Full chart &amp; show-your-math <ArrowRight size={13} />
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
  return { trend, raw, from, to };
}
