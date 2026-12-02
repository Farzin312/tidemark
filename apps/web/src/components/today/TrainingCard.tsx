'use client';

import { ArrowRight, Play } from 'lucide-react';
import Link from 'next/link';
import type { CardioOverviewDto, TodayDashboardDto, TrainingOverviewDto } from '@cadence/contracts';
import { ZONES, zoneSummary } from '../../lib/client/cardio-math';
import { addDays, fmtDate, fmtDuration, localDate, splitWorkoutTitle, weekdayShort } from '../../lib/client/format';
import type { ApiState } from '../../lib/client/hooks';
import { useMaxHr } from '../../lib/client/maxhr';
import { CycleWheel } from '../training/CycleWheel';
import { IconCardio, IconLiveBars } from '../ui/CadenceIcons';
import { Num } from '../ui/Num';
import { cx, Skeleton } from '../ui/kit';

/**
 * Next up: the active or next planned session with its Start / Resume action, then the week's cardio.
 * `surface="bare"` (default) is the open hero slot on Today: no frame, the rotation drawn as a slim rail.
 * `surface="panel"` keeps the framed card with the full cycle wheel.
 *
 * Until the day (or the training overview) has answered, every line is a placeholder: it never says
 * "Nothing planned", "— sessions" or "Cardio could not be loaded" about something it has not read yet.
 */
export function TrainingCard({
  training,
  overview,
  cardio,
  cardioWeek,
  date,
  surface = 'bare',
  className,
}: {
  training: TodayDashboardDto['training'] | null;
  overview: ApiState<TrainingOverviewDto>;
  cardio: TodayDashboardDto['cardio'] | null;
  cardioWeek: ApiState<CardioOverviewDto>;
  date: string;
  surface?: 'bare' | 'panel';
  className?: string;
}) {
  const template = overview.data?.template ?? null;
  const next = training?.next_planned ?? overview.data?.next_planned ?? null;
  const active = training?.active_session ?? null;
  const days = template
    ? [...template.days].sort((a, b) => a.cycle_position - b.cycle_position).map((d) => ({ position: d.cycle_position, name: splitWorkoutTitle(d.name).title || d.name, focus: d.focus }))
    : next
      ? Array.from({ length: next.cycle_length }, (_, i) => ({ position: i + 1, name: i + 1 === next.cycle_position ? splitWorkoutTitle(next.day_name).title || next.day_name : `Session ${i + 1}` }))
      : [];
  // A `Week 1 Wednesday` + `Upper A` day name reads as `Upper A`, with the schedule as a quiet eyebrow.
  const parsed = active ? splitWorkoutTitle(active.title ?? 'Workout') : next ? splitWorkoutTitle(next.day_name) : null;
  const shownTitle = active ? parsed?.title || 'Workout' : next ? parsed?.title || next.day_name : null;
  const nextPos = next?.cycle_position ?? template?.next_cycle_position ?? null;
  const span = template?.cycle_span_days ?? null;
  const cycle = next?.cycle_number ?? template?.cycle_number ?? null;
  const framed = surface === 'panel';
  const loading = !training && overview.data === null && !overview.error;

  const body = (
    <div className="min-w-0">
      <div className="flex items-center gap-2">
        <p className="eyebrow">
          {active ? 'In progress' : 'Next up'}
          {parsed?.schedule ? <span className="normal-case tracking-normal font-medium text-ink-3"> · {parsed.schedule}</span> : null}
        </p>
        {active ? (
          <span className="inline-flex items-center gap-1 rounded-md border border-coral/40 bg-coral-soft px-1.5 py-[3px] text-[10px] font-extrabold uppercase leading-none tracking-[0.14em] text-coral-ink">
            <IconLiveBars size={12} tone="coral" /> Live
          </span>
        ) : null}
      </div>
      {loading ? (
        <Skeleton className="mt-2 h-8 w-3/5" />
      ) : (
        <p className="display mt-1.5 truncate text-[26px] font-bold leading-[1.1] tracking-[-0.03em] text-ink sm:text-[30px]">{shownTitle ?? 'Nothing planned'}</p>
      )}
      {loading ? (
        <Skeleton className="mt-2.5 h-4 w-2/5" />
      ) : (
        <p className="mt-1.5 text-[13px] leading-snug text-ink-2">
          {active ? (
            <>Started {fmtDate(localDate(new Date(active.started_at)))}</>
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
      )}
      <div className="mt-3.5 flex flex-wrap items-center gap-x-4 gap-y-2">
        {loading ? (
          <Skeleton className="h-10 w-36 !rounded-full" />
        ) : (
          <Link href={active ? '/training?session=active' : '/training?start=1'} className="btn btn-ink max-w-full">
            <Play size={14} className="shrink-0" aria-hidden /> <span className="truncate">{active ? 'Resume workout' : next ? `Start ${shownTitle}` : 'Open Training'}</span>
          </Link>
        )}
        {training ? (
          <p className="text-[12px] text-ink-3">
            <span className="num text-ink-2">{training.sessions_this_week}</span>
            {training.sessions_target_per_week ? (
              <>
                {' '}
                of <span className="num">{training.sessions_target_per_week}</span>
              </>
            ) : null}{' '}
            {training.sessions_this_week === 1 && !training.sessions_target_per_week ? 'session' : 'sessions'} this week
          </p>
        ) : loading ? (
          <Skeleton className="h-3.5 w-32" />
        ) : null}
      </div>
    </div>
  );

  if (framed) {
    return (
      <div className={cx('panel @container flex h-full flex-col px-5 py-5 sm:px-6', className)}>
        <div className="grid items-center gap-x-5 gap-y-4 @md:grid-cols-[auto_1fr]">
          {loading ? (
            <Skeleton className="mx-auto h-[168px] w-[168px] !rounded-full" />
          ) : (
            <CycleWheel
              days={days}
              next={nextPos}
              size={168}
              center={
                days.length > 0 ? (
                  <>
                    <p className="eyebrow !text-[9.5px]">Cycle {cycle ?? '—'}</p>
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
          {body}
        </div>
        <CardioMini cardio={cardio} week={cardioWeek} date={date} />
      </div>
    );
  }

  return (
    <div className={className}>
      {body}
      {days.length > 0 ? <CycleRail days={days} next={nextPos} cycle={cycle} span={span} /> : null}
      <CardioMini cardio={cardio} week={cardioWeek} date={date} />
    </div>
  );
}

/** The rotation as one slim rail: ink = done this cycle, Electric Cobalt = next, hairline = still ahead. Rounded bars, never dots. */
function CycleRail({ days, next, cycle, span }: { days: readonly { position: number; name: string; focus?: string | null }[]; next: number | null; cycle: number | null; span: number | null }) {
  return (
    <div className="mt-4">
      <ol className="flex gap-1" aria-label={`Rotation of ${days.length} sessions${next ? `, session ${next} is next` : ''}`}>
        {days.map((d) => {
          const isNext = next !== null && d.position === next;
          const done = next !== null && d.position < next;
          return (
            <li
              key={d.position}
              title={`${d.position}. ${d.name}${d.focus ? ` · ${d.focus}` : ''} (${isNext ? 'next' : done ? 'done this cycle' : 'upcoming'})`}
              className={cx('h-[5px] min-w-0 flex-1 rounded-[2px]', isNext ? 'bg-accent' : done ? 'bg-ink/80' : 'bg-line')}
            />
          );
        })}
      </ol>
      <p className="num mt-1.5 text-[12px] text-ink-3">
        Cycle {cycle ?? '—'} · session {next ?? '—'}/{days.length}
        {span ? ` · ${span} days` : ''}
      </p>
    </div>
  );
}

function CardioMini({ cardio, week, date }: { cardio: TodayDashboardDto['cardio'] | null; week: ApiState<CardioOverviewDto>; date: string }) {
  const [maxHr] = useMaxHr();
  const acts = week.data?.activities ?? [];
  const dates = Array.from({ length: 7 }, (_, i) => addDays(date, i - 6));
  const perDay = dates.map((d) => acts.filter((a) => a.local_date === d).reduce((s, a) => s + a.duration_s, 0));
  const peak = Math.max(1800, ...perDay);
  // Sum exactly what the bars plot, so the readout can never contradict them; the day's rollup is only a fallback.
  const totalS = week.data ? perDay.reduce((a, b) => a + b, 0) : (cardio?.week_moving_s ?? null);
  const zones = maxHr ? zoneSummary(acts, maxHr) : null;
  const zoneTotal = zones ? zones.coveredSeconds + zones.uncoveredSeconds : 0;
  // Nothing has answered yet (neither the day nor the week): placeholders, not an error and not zeros.
  const loading = cardio === null && week.data === null && !week.error;

  const head = (
    <div className="flex items-center justify-between gap-3">
      <p className="eyebrow flex items-center gap-1.5">
        <IconCardio size={15} /> Cardio · 7 days
      </p>
      <Link href="/cardio" className="link-target text-[12px] font-semibold text-ink-2 hover:text-ink">
        Cardio <ArrowRight size={12} aria-hidden />
      </Link>
    </div>
  );

  if (loading) {
    return (
      <div className="mt-5 border-t border-line pt-2.5">
        {head}
        <div className="mt-2 grid grid-cols-[auto_1fr] items-end gap-5" role="status" aria-label="Loading cardio">
          <Skeleton className="h-6 w-20" />
          <Skeleton className="h-[48px] w-full" />
        </div>
        <Skeleton className="mt-3 h-2.5 w-full !rounded-full" />
        <Skeleton className="mt-2 h-3 w-40" />
      </div>
    );
  }

  return (
    <div className="mt-5 border-t border-line pt-2.5">
      {head}
      <div className="mt-2 grid grid-cols-[auto_1fr] items-end gap-5">
        <p className="text-[24px] font-medium leading-none tracking-[-0.03em] text-ink">
          {totalS === null ? <Num value={null} unknownTip="Cardio could not be loaded" /> : <span className="num num-display">{fmtDuration(totalS)}</span>}
        </p>
        <div className="flex h-[48px] items-end gap-1.5" role="img" aria-label="Cardio minutes per day, last 7 days">
          {perDay.map((s, i) => (
            <div key={dates[i]} className="flex flex-1 flex-col items-center gap-1" title={`${fmtDate(dates[i] ?? date)} · ${s > 0 ? fmtDuration(s) : 'none'}`}>
              <div className="flex h-[32px] w-full items-end">
                <div
                  className={cx('h-full w-full origin-bottom rounded-t-[3px] transition-transform duration-500 ease-out', s > 0 ? 'bg-accent' : 'bg-line')}
                  style={{ transform: `scaleY(${s > 0 ? Math.max(0.12, s / peak).toFixed(3) : 0.06})` }}
                />
              </div>
              <span className="text-[12px] font-bold uppercase leading-none text-ink-3">{weekdayShort(dates[i] ?? date).slice(0, 1)}</span>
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
        {zones && zoneTotal > 0 ? (
          <p className="mt-1.5 text-[12px] text-ink-3">
            <span className="text-accent-ink">~</span> Zones (max <span className="num">{maxHr}</span> bpm)
          </p>
        ) : maxHr ? (
          <p className="mt-1.5 text-[12px] text-ink-3">No heart-rate data this week.</p>
        ) : (
          <Link href="/cardio" className="link-target text-[12px] font-semibold text-ink-2 underline decoration-dotted underline-offset-2 hover:text-ink">
            Set max heart rate to see zones
          </Link>
        )}
      </div>
    </div>
  );
}
