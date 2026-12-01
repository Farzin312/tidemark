'use client';

import { ArrowRight, Play } from 'lucide-react';
import Link from 'next/link';
import type { CardioOverviewDto, TodayDashboardDto, TrainingOverviewDto } from '@cadence/contracts';
import { ZONES, zoneSummary } from '../../lib/client/cardio-math';
import { addDays, fmtDate, fmtDuration, weekdayShort } from '../../lib/client/format';
import type { ApiState } from '../../lib/client/hooks';
import { useMaxHr } from '../../lib/client/maxhr';
import { CycleWheel } from '../training/CycleWheel';
import { IconCardio } from '../ui/CadenceIcons';
import { Num } from '../ui/Num';
import { cx, Skeleton } from '../ui/kit';

/** Cycle wheel and next session, with the week's cardio minutes and zone split underneath. */
export function TrainingCard({
  training,
  overview,
  cardio,
  cardioWeek,
  date,
}: {
  training: TodayDashboardDto['training'] | null;
  overview: ApiState<TrainingOverviewDto>;
  cardio: TodayDashboardDto['cardio'] | null;
  cardioWeek: ApiState<CardioOverviewDto>;
  date: string;
}) {
  const template = overview.data?.template ?? null;
  const next = training?.next_planned ?? overview.data?.next_planned ?? null;
  const active = training?.active_session ?? null;
  const days = template
    ? [...template.days].sort((a, b) => a.cycle_position - b.cycle_position).map((d) => ({ position: d.cycle_position, name: d.name, focus: d.focus }))
    : next
      ? Array.from({ length: next.cycle_length }, (_, i) => ({ position: i + 1, name: i + 1 === next.cycle_position ? next.day_name : `Session ${i + 1}` }))
      : [];
  const nextPos = next?.cycle_position ?? template?.next_cycle_position ?? null;
  const span = template?.cycle_span_days ?? null;

  return (
    <div className="panel @container flex h-full flex-col px-5 py-5 sm:px-6">
      <div className="grid items-center gap-x-5 gap-y-4 @md:grid-cols-[auto_1fr]">
        {overview.initial && !training ? (
          <Skeleton className="mx-auto h-[168px] w-[168px] !rounded-full" />
        ) : (
          <CycleWheel
            days={days}
            next={nextPos}
            size={168}
            center={
              days.length > 0 ? (
                <>
                  <p className="eyebrow !text-[9.5px]">Cycle {next?.cycle_number ?? template?.cycle_number ?? '—'}</p>
                  <p className="num mt-0.5 text-[26px] font-medium leading-none tracking-[-0.04em] text-ink">
                    {nextPos ?? '—'}
                    <span className="text-[15px] text-ink-3">/{days.length}</span>
                  </p>
                  {span ? <p className="num mt-1 text-[10px] text-ink-3">{span} days</p> : null}
                </>
              ) : (
                <p className="text-[11.5px] leading-snug text-ink-3">No rotation yet</p>
              )
            }
          />
        )}
        <div className="min-w-0">
          <p className="eyebrow">{active ? 'In progress' : 'Next up'}</p>
          <p className="display mt-1.5 text-[26px] leading-[1.04] text-ink sm:text-[30px]">{active ? (active.title ?? 'Workout') : (next?.day_name ?? 'Nothing planned')}</p>
          <p className="mt-1.5 text-[13px] leading-snug text-ink-2">
            {active ? (
              <>Started {fmtDate(active.started_at.slice(0, 10))}</>
            ) : next ? (
              <>
                {next.focus ? <span>{next.focus} · </span> : null}
                <span className="num">{next.planned_exercise_count}</span> exercises
                {next.estimated_duration_min ? (
                  <>
                    {' '}
                    · <Num value={next.estimated_duration_min} unit="min" estimated why="Planned duration" />
                  </>
                ) : null}
              </>
            ) : (
              'Set up a rotation in Training.'
            )}
          </p>
          <p className="mt-2 text-[12px] text-ink-3">
            <span className="num text-ink-2">{training?.sessions_this_week ?? '—'}</span>
            {training?.sessions_target_per_week ? (
              <>
                {' '}
                of <span className="num">{training.sessions_target_per_week}</span>
              </>
            ) : null}{' '}
            sessions this week
          </p>
          <Link href={active ? '/training?session=active' : '/training?start=1'} className="btn btn-ink mt-3 max-w-full">
            <Play size={14} className="shrink-0" aria-hidden /> <span className="truncate">{active ? 'Resume workout' : next ? `Start ${next.day_name}` : 'Open Training'}</span>
          </Link>
        </div>
      </div>

      <CardioMini cardio={cardio} week={cardioWeek} date={date} />
    </div>
  );
}

function CardioMini({ cardio, week, date }: { cardio: TodayDashboardDto['cardio'] | null; week: ApiState<CardioOverviewDto>; date: string }) {
  const [maxHr] = useMaxHr();
  const acts = week.data?.activities ?? [];
  const dates = Array.from({ length: 7 }, (_, i) => addDays(date, i - 6));
  const perDay = dates.map((d) => acts.filter((a) => a.local_date === d).reduce((s, a) => s + a.duration_s, 0));
  const peak = Math.max(1800, ...perDay);
  const totalS = cardio?.week_moving_s ?? (week.data ? perDay.reduce((a, b) => a + b, 0) : null);
  const zones = maxHr ? zoneSummary(acts, maxHr) : null;
  const zoneTotal = zones ? zones.coveredSeconds + zones.uncoveredSeconds : 0;

  return (
    <div className="mt-5 border-t border-line pt-4">
      <div className="flex items-baseline justify-between gap-3">
        <p className="eyebrow flex items-center gap-1.5">
          <IconCardio size={15} /> Cardio · 7 days
        </p>
        <Link href="/cardio" className="inline-flex items-center gap-1 text-[12px] font-semibold text-ink-2 hover:text-ink">
          Cardio <ArrowRight size={12} aria-hidden />
        </Link>
      </div>
      <div className="mt-3 grid grid-cols-[auto_1fr] items-end gap-5">
        <p className="text-[24px] font-medium leading-none tracking-[-0.03em] text-ink">
          {totalS === null ? <Num value={null} unknownTip="Cardio could not be loaded" /> : <span className="num">{fmtDuration(totalS)}</span>}
        </p>
        <div className="flex h-[46px] items-end gap-1.5" role="img" aria-label="Cardio minutes per day, last 7 days">
          {perDay.map((s, i) => (
            <div key={dates[i]} className="flex flex-1 flex-col items-center gap-1" title={`${fmtDate(dates[i] ?? date)} · ${s > 0 ? fmtDuration(s) : 'none'}`}>
              <div className="flex h-[32px] w-full items-end">
                <div
                  className={cx('h-full w-full origin-bottom rounded-t-[3px] transition-transform duration-500 ease-out', s > 0 ? 'bg-ink' : 'bg-line')}
                  style={{ transform: `scaleY(${s > 0 ? Math.max(0.12, s / peak).toFixed(3) : 0.06})` }}
                />
              </div>
              <span className="text-[9px] font-bold uppercase text-ink-3">{weekdayShort(dates[i] ?? date).slice(0, 1)}</span>
            </div>
          ))}
        </div>
      </div>
      {/* zones */}
      <div className="mt-3">
        {zones && zoneTotal > 0 ? (
          <div className="flex h-2.5 w-full overflow-hidden rounded-full" role="img" aria-label="Estimated time in heart-rate zones">
            {zones.zones.map((z) =>
              z.seconds > 0 ? <span key={z.zone} style={{ width: `${(z.seconds / zoneTotal) * 100}%`, background: ZONES[z.zone - 1]?.color }} title={`~Zone ${z.zone} · ${fmtDuration(z.seconds)}`} /> : null,
            )}
            {zones.uncoveredSeconds > 0 ? <span className="hatch" style={{ width: `${(zones.uncoveredSeconds / zoneTotal) * 100}%` }} title={`No heart rate · ${fmtDuration(zones.uncoveredSeconds)}`} /> : null}
          </div>
        ) : (
          <div className="hatch h-2.5 w-full rounded-full" />
        )}
        <p className="mt-1.5 text-[11px] text-ink-3">
          {zones && zoneTotal > 0 ? (
            <>
              <span className="text-accent-ink">~</span> Zones (max <span className="num">{maxHr}</span> bpm)
            </>
          ) : maxHr ? (
            'No heart-rate data this week.'
          ) : (
            <>
              Set max heart rate in{' '}
              <Link href="/cardio" className="font-semibold text-ink-2 underline decoration-dotted underline-offset-2">
                Cardio
              </Link>{' '}
              to see zones.
            </>
          )}
        </p>
      </div>
    </div>
  );
}
