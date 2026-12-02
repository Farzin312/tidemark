'use client';

import { Check } from 'lucide-react';
import type { ReactNode } from 'react';
import type { StreakDayDto, StreaksSummaryDto } from '../../lib/client/api';
import { fmt, fmtDate, weekdayShort } from '../../lib/client/format';
import { energyValue, useUnits, type Units } from '../../lib/client/units';
import { IconBarbell, IconFuelFlame, IconScaleWave, IconShield } from '../ui/CadenceIcons';
import { cx, Meter } from '../ui/kit';

/**
 * Consistency at a glance, straight from the server's streak summary: the current logging streak (or, when
 * today is still empty, a plain reminder of what is at stake), the last seven days as rounded-square day tiles
 * that jump to that day, and four quiet counters. Frameless: the page decides whether it sits in a card.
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
  /** The day currently on screen, ringed in the tile strip. */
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
      <div className="flex items-start gap-3">
        <span aria-hidden className={cx('grid h-11 w-11 shrink-0 place-items-center rounded-xl border', streak > 0 ? 'border-coral/35 bg-coral-soft text-coral-ink' : 'border-line bg-surface text-ink-3')}>
          <IconFuelFlame size={24} tone={streak > 0 ? 'coral' : 'ink'} strokeWidth={1.8} />
        </span>
        <div className="min-w-0">
          <p className="eyebrow">Consistency</p>
          {atRisk ? (
            <p className="mt-1 max-w-[30ch] text-[17px] font-semibold leading-snug tracking-[-0.02em] text-ink">
              Log today to keep your <span className="num">{fmt(streak)}</span>-day streak
            </p>
          ) : (
            <p className="mt-0.5 flex items-baseline gap-2">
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
      </div>

      {days.length > 0 ? (
        <>
          <ol className="mt-4 grid grid-cols-7 gap-1.5 sm:gap-2" aria-label="Last 7 days">
            {days.map((d, i) => (
              <StreakTile key={d.date} day={d} isToday={d.date === today} isSelected={d.date === selected} align={i < 2 ? 'left' : i > days.length - 3 ? 'right' : undefined} units={units} onPick={onPick} />
            ))}
          </ol>
          <TileLegend className="mt-3" />
        </>
      ) : null}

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

export type TileGlyph = 'workout' | 'meal' | 'weigh' | 'check' | 'rest' | null;

const TILE: Record<Exclude<TileGlyph, null>, string> = {
  workout: 'border-gold/45 bg-gold-soft text-gold-ink',
  meal: 'border-coral/40 bg-coral-soft text-coral-ink',
  weigh: 'border-cobalt/40 bg-cobalt-soft text-cobalt-ink',
  check: 'border-accent/40 bg-accent-soft text-accent-ink',
  rest: 'border-line bg-surface text-ink-3',
};

/**
 * One day as a rounded-square tile (never a dot). The glyph names the day's biggest record: a barbell for a
 * session, a flame for fuel, the scale for a weigh-in, a check for anything else, a shield for a recovery day.
 * Micro-bars along the base mark every kind that was logged. An empty day is a plain surface tile with its
 * date; a day whose history is unknown is dashed; a future day is faint.
 */
export function DayTile({
  date,
  label,
  glyph,
  marks,
  state,
  isToday,
  isSelected,
  tip,
  align,
  onPick,
}: {
  date: string;
  label: string;
  glyph: TileGlyph;
  marks?: { fuel: boolean; train: boolean; body: boolean } | null;
  state: 'known' | 'unknown' | 'future';
  isToday: boolean;
  isSelected: boolean;
  tip: string;
  align?: 'left' | 'right';
  onPick: (date: string) => void;
}) {
  const future = state === 'future';
  return (
    <li className="flex min-w-0 flex-col items-center">
      <button
        type="button"
        onClick={() => onPick(date)}
        disabled={future}
        aria-label={`${fmtDate(date)}. ${tip}`}
        aria-current={isSelected ? 'date' : undefined}
        data-tip={tip}
        data-tip-align={align}
        className={cx(
          'relative grid aspect-square w-full max-w-[52px] place-items-center rounded-xl border outline-offset-2 transition-transform duration-150 active:scale-95',
          state === 'known' ? (glyph ? TILE[glyph] : 'border-line bg-surface text-ink-3') : 'border-dashed border-line-strong bg-transparent text-ink-3',
          future && 'cursor-default opacity-50',
          isSelected && 'ring-2 ring-ink ring-offset-2 ring-offset-elevated',
        )}
      >
        {state === 'known' && glyph === 'workout' ? (
          <IconBarbell size={20} tone="gold" strokeWidth={1.8} />
        ) : state === 'known' && glyph === 'meal' ? (
          <IconFuelFlame size={20} tone="coral" strokeWidth={1.8} />
        ) : state === 'known' && glyph === 'weigh' ? (
          <IconScaleWave size={20} tone="cobalt" strokeWidth={1.8} />
        ) : state === 'known' && glyph === 'check' ? (
          <Check size={18} strokeWidth={2.6} aria-hidden />
        ) : state === 'known' && glyph === 'rest' ? (
          <IconShield size={18} tone="ink" />
        ) : (
          <span className="num text-[12px] font-medium">{Number(date.slice(8))}</span>
        )}
        {marks && (marks.fuel || marks.train || marks.body) ? (
          <span aria-hidden className="pointer-events-none absolute inset-x-0 bottom-[4px] flex justify-center gap-[2px]">
            {marks.fuel ? <span className="h-[3px] w-2 rounded-[1px] bg-coral" /> : null}
            {marks.train ? <span className="h-[3px] w-2 rounded-[1px] bg-gold" /> : null}
            {marks.body ? <span className="h-[3px] w-2 rounded-[1px] bg-cobalt" /> : null}
          </span>
        ) : null}
      </button>
      <span className={cx('mt-1 text-[10px] font-semibold uppercase tracking-[0.06em]', isToday ? 'text-accent-ink' : 'text-ink-3')}>{label}</span>
    </li>
  );
}

/** The key under a tile strip: icon glyphs in their semantic inks, never coloured circles. */
export function TileLegend({ rest = false, className }: { rest?: boolean; className?: string }) {
  return (
    <ul className={cx('flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11px] text-ink-3', className)} aria-label="Legend">
      <li className="flex items-center gap-1">
        <IconFuelFlame size={12} tone="coral" strokeWidth={2} className="text-coral-ink" /> Fuel
      </li>
      <li className="flex items-center gap-1">
        <IconBarbell size={12} tone="gold" strokeWidth={2} className="text-gold-ink" /> Training
      </li>
      <li className="flex items-center gap-1">
        <IconScaleWave size={12} tone="cobalt" strokeWidth={2} className="text-cobalt-ink" /> Weigh-in
      </li>
      {rest ? (
        <li className="flex items-center gap-1">
          <IconShield size={12} tone="ink" /> Recovery
        </li>
      ) : (
        <li className="flex items-center gap-1">
          <Check size={12} strokeWidth={2.6} className="text-accent-ink" aria-hidden /> Logged
        </li>
      )}
    </ul>
  );
}

function StreakTile({ day, isToday, isSelected, align, units, onPick }: { day: StreakDayDto; isToday: boolean; isSelected: boolean; align?: 'left' | 'right'; units: Units; onPick: (date: string) => void }) {
  const trained = day.has_workout || day.has_cardio;
  const glyph: TileGlyph = trained ? 'workout' : day.has_meal ? 'meal' : day.has_weigh_in ? 'weigh' : day.active ? 'check' : null;
  return (
    <DayTile
      date={day.date}
      label={weekdayShort(day.date)}
      glyph={glyph}
      marks={{ fuel: day.has_meal, train: trained, body: day.has_weigh_in }}
      state="known"
      isToday={isToday}
      isSelected={isSelected}
      tip={dayTip(day, units)}
      align={align}
      onPick={onPick}
    />
  );
}
