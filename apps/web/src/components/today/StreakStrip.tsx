'use client';

import type { ReactNode } from 'react';
import type { StreakDayDto, StreaksSummaryDto } from '../../lib/client/api';
import { fmt, fmtDate, weekdayShort } from '../../lib/client/format';
import { energyValue, useUnits, type Units } from '../../lib/client/units';
import { cx, Meter } from '../ui/kit';

/**
 * Consistency at a glance, straight from the server's streak summary: the current logging streak (or, when
 * today is still empty, a plain reminder of what is at stake), the last seven days as dots that jump to that
 * day, and four quiet counters. Frameless — it sits on the canvas under a hairline, never in a card.
 */
export function StreakStrip({
  streaks,
  today,
  selected,
  onPick,
  className,
}: {
  streaks: StreaksSummaryDto;
  today: string;
  /** The day currently on screen, ringed in the dot strip. */
  selected?: string;
  onPick: (date: string) => void;
  className?: string;
}) {
  const units = useUnits();
  const s = streaks;
  const days = [...(s.last_7_days ?? [])].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const streak = s.logging_streak_days;
  const atRisk = s.streak_at_risk && streak > 0;
  const target = s.sessions_target;

  return (
    <section aria-label="Streaks and consistency" className={cx('@container/streak', className)}>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <p className="eyebrow">Consistency</p>
          {atRisk ? (
            <p className="mt-1.5 max-w-[26ch] text-[17px] font-semibold leading-snug tracking-[-0.02em] text-ink">
              Log today to keep your <span className="num">{fmt(streak)}</span>-day streak
            </p>
          ) : (
            <p className="mt-1 flex items-baseline gap-2">
              <span className="num num-display text-[34px] font-semibold leading-none text-ink">{fmt(streak)}</span>
              <span className="text-[15px] font-medium text-ink-2">day streak</span>
            </p>
          )}
          <p className="mt-1.5 text-[12px] leading-snug text-ink-3">
            {atRisk
              ? 'Nothing logged yet today. A meal, a workout or a weigh-in counts.'
              : streak === 0
                ? 'Log a meal, a workout or a weigh-in to start one.'
                : s.logged_today
                  ? 'Logged today.'
                  : 'Running through yesterday.'}
          </p>
        </div>

        {days.length > 0 ? (
          <ol className="flex gap-0.5 md:gap-1" aria-label="Last 7 days">
            {days.map((d, i) => (
              <DayDot key={d.date} day={d} isToday={d.date === today} isSelected={d.date === selected} align={i < 2 ? 'left' : i > days.length - 3 ? 'right' : undefined} units={units} onPick={onPick} />
            ))}
          </ol>
        ) : null}
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-x-5 gap-y-4 border-t border-line pt-4 @lg/streak:grid-cols-4">
        <Stat
          label="Training week"
          note={`${fmt(s.training_weeks_streak)} wk in a row`}
          meter={target !== null ? <Meter value={s.sessions_this_week} max={target} tone="gold" label="Sessions this week against the weekly target" /> : null}
        >
          <span className="num">{fmt(s.sessions_this_week)}</span>
          <span className="num text-[13px] font-medium text-ink-3">{target !== null ? `/${fmt(target)}` : ''} session{target === null && s.sessions_this_week === 1 ? '' : 's'}</span>
        </Stat>
        <Stat label="Protein" note="on target in a row">
          <span className="num">{fmt(s.protein_streak_days)}</span>
          <span className="text-[13px] font-medium text-ink-3"> day{s.protein_streak_days === 1 ? '' : 's'}</span>
        </Stat>
        <Stat label="Last 30 days" note="with something logged" meter={<Meter value={s.active_days_30d} max={30} tone="accent" label="Active days in the last 30" />}>
          <span className="num">{fmt(s.active_days_30d)}</span>
          <span className="num text-[13px] font-medium text-ink-3">/30 days</span>
        </Stat>
        <Stat label="Longest streak" note={`Weighed in ${fmt(s.weigh_in_days_7d)} of the last 7 days`}>
          <span className="num">{fmt(s.longest_logging_streak_days)}</span>
          <span className="text-[13px] font-medium text-ink-3"> day{s.longest_logging_streak_days === 1 ? '' : 's'}</span>
        </Stat>
      </dl>
    </section>
  );
}

function Stat({ label, note, meter, children }: { label: string; note: string; meter?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="eyebrow truncate !text-[10px]">{label}</dt>
      <dd className="mt-1">
        <span className="block truncate text-[19px] font-semibold leading-none tracking-[-0.03em] text-ink">{children}</span>
        {meter ? <span className="mt-2 block">{meter}</span> : null}
        <span className="mt-1.5 block text-[11px] leading-snug text-ink-3">{note}</span>
      </dd>
    </div>
  );
}

function dayTip(d: StreakDayDto, units: Units): string {
  const what = [d.has_meal ? 'Meals' : null, d.has_workout ? 'Workout' : null, d.has_cardio ? 'Cardio' : null, d.has_weigh_in ? 'Weigh-in' : null].filter(Boolean);
  if (what.length === 0 && !d.active) return 'Nothing logged';
  const energy = energyValue(d.kcal, units);
  const numbers = [energy !== null ? `${fmt(energy)} ${units.energy_unit}` : null, d.protein_g !== null ? `${fmt(d.protein_g)} g protein` : null].filter(Boolean);
  return [...(what.length > 0 ? what : ['Logged']), ...numbers].join(' · ');
}

/** One day: accent ring = something logged, gold core = trained, cobalt pip = weighed in. Shape, not hue alone. */
function DayDot({ day, isToday, isSelected, align, units, onPick }: { day: StreakDayDto; isToday: boolean; isSelected: boolean; align?: 'left' | 'right'; units: Units; onPick: (date: string) => void }) {
  const tip = dayTip(day, units);
  const trained = day.has_workout || day.has_cardio;
  return (
    <li className="flex flex-col items-center">
      <button
        type="button"
        onClick={() => onPick(day.date)}
        aria-label={`${fmtDate(day.date)}. ${tip}`}
        aria-current={isSelected ? 'date' : undefined}
        data-tip={tip}
        data-tip-align={align}
        className="grid h-11 w-11 place-items-center rounded-full outline-offset-2 transition-transform duration-150 active:scale-95 md:h-9 md:w-9"
      >
        <svg viewBox="0 0 36 36" className="h-9 w-9" aria-hidden>
          <circle cx={18} cy={18} r={12} fill="none" stroke={day.active ? 'var(--accent)' : 'var(--line-strong)'} strokeWidth={day.active ? 3 : 1.5} strokeDasharray={day.active ? undefined : '2 3.5'} />
          {trained ? <circle cx={18} cy={18} r={6.5} fill="var(--gold)" /> : day.active ? <circle cx={18} cy={18} r={2.5} fill="var(--accent)" /> : null}
          {day.has_weigh_in ? <circle cx={29} cy={7} r={3} fill="var(--cobalt)" stroke="var(--bg)" strokeWidth={1.5} /> : null}
          {isSelected ? <circle cx={18} cy={18} r={16.75} fill="none" stroke="var(--ink)" strokeWidth={1.25} /> : null}
        </svg>
      </button>
      <span className={cx('mt-0.5 text-[10px] font-semibold uppercase tracking-[0.06em]', isToday ? 'text-accent-ink' : 'text-ink-3')}>{weekdayShort(day.date)}</span>
    </li>
  );
}
