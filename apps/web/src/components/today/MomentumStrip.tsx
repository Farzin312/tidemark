import { Check } from 'lucide-react';
import { addDays, weekdayShort } from '../../lib/client/format';
import { IconBarbell, IconShield } from '../ui/CadenceIcons';
import { Skeleton } from '../ui/kit';
import { DayTile, type TileGlyph } from './StreakStrip';

export interface MomentumDay {
  date: string;
  /** null = this day's history could not be read (unknown, not "missed"). */
  logged: boolean | null;
  workout: boolean | null;
  future: boolean;
}

/**
 * Seven days at a glance as rounded-square day tiles: an Electric Cobalt check = something was logged, a gold barbell = a
 * workout, a shield = a recovery day. There is no streak counter and nothing ever "breaks". Frameless: the page
 * decides whether it sits in a card.
 *
 * `loading` (history not answered yet) draws placeholders. It never prints `0/7 logged` for a week it has not
 * read: a count appears only once at least one day is actually known.
 */
export function MomentumStrip({
  days,
  today,
  onPick,
  selected,
  loading = false,
  className,
}: {
  days: readonly MomentumDay[];
  today: string;
  selected: string;
  onPick: (date: string) => void;
  /** The week's history is still being read. */
  loading?: boolean;
  className?: string;
}) {
  const past = days.filter((d) => !d.future);
  const known = past.filter((d) => d.logged !== null);
  const logged = known.filter((d) => d.logged).length;
  const workouts = past.filter((d) => d.workout).length;

  if (loading || days.length === 0) {
    return (
      <div className={className} role="status" aria-label="Loading the last 7 days">
        <div className="flex items-center justify-between gap-3">
          <p className="eyebrow">Momentum · 7 days</p>
          <Skeleton className="h-3.5 w-32" />
        </div>
        <div className="mt-3.5 grid grid-cols-7 gap-1 sm:gap-2">
          {Array.from({ length: 7 }, (_, i) => (
            <div key={i} className="flex min-w-0 flex-col items-center">
              <Skeleton className="aspect-square w-full max-w-[52px] !rounded-xl" />
              <Skeleton className="mt-2 h-2 w-6" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className={className}>
      <div className="flex items-baseline justify-between gap-3">
        <p className="eyebrow">Momentum · 7 days</p>
        <p className="text-[12.5px] text-ink-3">
          {known.length === 0 ? (
            'History unavailable'
          ) : (
            <>
              <span className="num font-semibold text-ink">{logged}</span>
              <span className="num">/{known.length}</span> logged
              <span className="mx-1.5">·</span>
              <span className="num font-semibold text-ink">{workouts}</span> workout{workouts === 1 ? '' : 's'}
            </>
          )}
        </p>
      </div>

      <ol className="mt-3.5 grid grid-cols-7 gap-1.5 sm:gap-2">
        {days.map((d, i) => {
          const isToday = d.date === today;
          const rest = !d.future && d.workout === false;
          const tip = d.future ? 'Ahead' : d.logged === null ? 'Unavailable' : `${d.logged ? 'Logged' : 'Nothing logged'} · ${d.workout ? 'Workout' : 'Recovery'}`;
          const glyph: TileGlyph = d.workout ? 'workout' : d.logged ? 'check' : rest ? 'rest' : null;
          return (
            <DayTile
              key={d.date}
              date={d.date}
              label={isToday ? 'Today' : weekdayShort(d.date)}
              glyph={glyph}
              state={d.future ? 'future' : d.logged === null && d.workout !== true ? 'unknown' : 'known'}
              isToday={isToday}
              isSelected={d.date === selected}
              tip={tip}
              align={i < 2 ? 'left' : i > 4 ? 'right' : undefined}
              onPick={onPick}
            />
          );
        })}
      </ol>

      <ul className="mt-3 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11px] text-ink-3" aria-label="Legend">
        <li className="flex items-center gap-1">
          <Check size={12} strokeWidth={2.6} className="text-accent-ink" aria-hidden /> Logged
        </li>
        <li className="flex items-center gap-1">
          <IconBarbell size={12} tone="gold" strokeWidth={2} className="text-gold-ink" /> Workout
        </li>
        <li className="flex items-center gap-1">
          <IconShield size={12} tone="ink" /> Recovery
        </li>
      </ul>
    </div>
  );
}

/** The 7 dates ending at `end`, oldest first. */
export function weekEnding(end: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(end, i - 6));
}
