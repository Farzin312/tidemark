import { addDays, fmtDate, weekdayShort } from '../../lib/client/format';
import { IconShield, IconTrain } from '../ui/CadenceIcons';
import { cx, Skeleton } from '../ui/kit';

export interface MomentumDay {
  date: string;
  /** null = this day's history could not be read (unknown, not "missed"). */
  logged: boolean | null;
  workout: boolean | null;
  future: boolean;
}

/**
 * Seven days at a glance. Terracotta ring = something was logged, gold core = a workout, shield = a recovery
 * day. There is no streak counter and nothing ever "breaks". Frameless: it sits directly on the canvas.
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
              <Skeleton className="aspect-square w-full max-w-[44px] !rounded-full sm:max-w-[48px]" />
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

      <ol className="mt-3.5 grid grid-cols-7 gap-1 sm:gap-2">
        {days.map((d, i) => {
          const isToday = d.date === today;
          const isSel = d.date === selected;
          const rest = !d.future && d.workout === false;
          const tip = d.future ? 'Ahead' : d.logged === null ? 'Unavailable' : `${d.logged ? 'Logged' : 'Nothing logged'} · ${d.workout ? 'Workout' : 'Recovery'}`;
          return (
            <li key={d.date} className="flex min-w-0 flex-col items-center">
              <button
                type="button"
                onClick={() => onPick(d.date)}
                disabled={d.future}
                aria-label={`${fmtDate(d.date)}. ${tip}`}
                aria-current={isSel ? 'date' : undefined}
                data-tip={tip}
                data-tip-align={i < 2 ? 'left' : i > 4 ? 'right' : undefined}
                className={cx(
                  'relative grid aspect-square w-full max-w-[44px] place-items-center rounded-full outline-offset-2 transition-transform duration-150 active:scale-95 sm:max-w-[48px]',
                  d.future && 'cursor-default opacity-50',
                )}
              >
                <svg viewBox="0 0 68 68" className="absolute inset-0 h-full w-full" aria-hidden>
                  {d.logged === null && !d.future ? (
                    <circle cx={34} cy={34} r={28} fill="none" stroke="var(--line-strong)" strokeWidth={4} strokeDasharray="1.5 5" />
                  ) : (
                    <circle cx={34} cy={34} r={28} fill="none" stroke={d.logged ? 'var(--accent)' : 'var(--line)'} strokeWidth={4} strokeDasharray={d.future ? '2 6' : undefined} />
                  )}
                  {d.workout ? <circle cx={34} cy={34} r={20} fill="var(--gold)" /> : null}
                  {isSel ? <circle cx={34} cy={34} r={33} fill="none" stroke="var(--ink)" strokeWidth={1.4} /> : null}
                </svg>
                <span className="relative">
                  {d.workout ? (
                    <IconTrain tone="ink" strokeWidth={1.7} className="h-4 w-4 text-bg sm:h-5 sm:w-5" />
                  ) : rest ? (
                    <IconShield tone="ink" className="h-4 w-4 text-ink-3 sm:h-5 sm:w-5" />
                  ) : (
                    <span className="num text-[12px] text-ink-3">{Number(d.date.slice(8))}</span>
                  )}
                </span>
              </button>
              <span className={cx('mt-1.5 text-[10px] font-semibold uppercase tracking-[0.08em]', isToday ? 'text-accent-ink' : 'text-ink-3')}>{isToday ? 'Today' : weekdayShort(d.date)}</span>
            </li>
          );
        })}
      </ol>

      <ul className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-ink-3">
        <li className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full border-2 border-accent" aria-hidden /> Logged
        </li>
        <li className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-gold" aria-hidden /> Workout
        </li>
        <li className="flex items-center gap-1.5">
          <IconShield size={13} tone="ink" /> Recovery
        </li>
      </ul>
    </div>
  );
}

/** The 7 dates ending at `end`, oldest first. */
export function weekEnding(end: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(end, i - 6));
}
