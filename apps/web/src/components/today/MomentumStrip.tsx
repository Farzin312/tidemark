import { addDays, fmtDate, weekdayShort } from '../../lib/client/format';
import { IconShield, IconTrain } from '../ui/CadenceIcons';
import { cx } from '../ui/kit';

export interface MomentumDay {
  date: string;
  /** null = this day's history could not be read (unknown, not "missed"). */
  logged: boolean | null;
  workout: boolean | null;
  future: boolean;
}

const SHIELD_TIP = 'Active recovery preserved — no streak guilt!';

/**
 * 7-Day Flexible Consistency Momentum Strip. Terracotta ring = something was logged, gold core = a session,
 * shield = a rest day that keeps momentum intact. There is no streak counter and nothing ever "breaks".
 */
export function MomentumStrip({ days, today, onPick, selected }: { days: readonly MomentumDay[]; today: string; selected: string; onPick: (date: string) => void }) {
  const past = days.filter((d) => !d.future);
  const logged = past.filter((d) => d.logged).length;
  const sessions = past.filter((d) => d.workout).length;
  const shields = past.filter((d) => d.workout === false).length;
  const unknown = past.filter((d) => d.logged === null).length;

  return (
    <div className="panel px-4 py-4 sm:px-6 sm:py-5">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:gap-8">
        <div className="shrink-0 lg:w-[210px]">
          <p className="display text-[26px] leading-[1.05] text-ink">
            <span className="num">{logged}</span>
            <span className="text-ink-3"> of </span>
            <span className="num">{past.length}</span> days
          </p>
          <p className="mt-1.5 text-[12.5px] leading-snug text-ink-3">
            with something logged · <span className="num text-ink-2">{sessions}</span> session{sessions === 1 ? '' : 's'} ·{' '}
            <span className="num text-ink-2">{shields}</span> recovery day{shields === 1 ? '' : 's'} kept
            {unknown > 0 ? <span> · {unknown} unknown</span> : null}
          </p>
        </div>

        <ol className="relative grid flex-1 grid-cols-7 gap-1 sm:gap-2">
          {/* the trail */}
          <span className="pointer-events-none absolute left-[7%] right-[7%] top-[30px] h-px bg-line-strong sm:top-[34px]" aria-hidden />
          {days.map((d) => {
            const isToday = d.date === today;
            const isSel = d.date === selected;
            const rest = !d.future && d.workout === false;
            const tip = d.future
              ? 'Ahead'
              : d.logged === null
                ? 'History for this day could not be read'
                : [d.logged ? 'Logged' : 'Nothing logged', d.workout ? 'session done' : SHIELD_TIP].join(' · ');
            return (
              <li key={d.date} className="relative flex flex-col items-center">
                <button
                  type="button"
                  onClick={() => onPick(d.date)}
                  disabled={d.future}
                  aria-label={`${fmtDate(d.date)}. ${tip}`}
                  aria-current={isSel ? 'date' : undefined}
                  data-tip={tip}
                  className={cx('group relative grid h-[60px] w-[60px] place-items-center rounded-full outline-offset-2 sm:h-[68px] sm:w-[68px]', d.future && 'cursor-default opacity-55')}
                >
                  <svg viewBox="0 0 68 68" className="absolute inset-0 h-full w-full" aria-hidden>
                    <circle cx={34} cy={34} r={31} fill="var(--bg)" />
                    {d.logged === null && !d.future ? (
                      <circle cx={34} cy={34} r={27} fill="none" stroke="var(--line-strong)" strokeWidth={5} strokeDasharray="1.5 5" />
                    ) : (
                      <>
                        <circle cx={34} cy={34} r={27} fill="none" stroke="var(--line)" strokeWidth={5} strokeDasharray={d.future ? '2 6' : undefined} />
                        {d.logged ? <circle className="arc" cx={34} cy={34} r={27} fill="none" stroke="var(--accent)" strokeWidth={5} strokeLinecap="round" /> : null}
                      </>
                    )}
                    {d.workout ? <circle cx={34} cy={34} r={18.5} fill="var(--gold)" /> : null}
                    {isSel ? <circle cx={34} cy={34} r={32.6} fill="none" stroke="var(--ink)" strokeWidth={1.4} /> : null}
                  </svg>
                  <span className="relative">
                    {d.workout ? (
                      <IconTrain size={21} tone="ink" strokeWidth={1.7} className="text-bg" />
                    ) : rest ? (
                      <IconShield size={24} className="text-ink-2" live={isToday} />
                    ) : (
                      <span className="num text-[13px] text-ink-3">{Number(d.date.slice(8))}</span>
                    )}
                  </span>
                </button>
                <span className={cx('mt-1.5 text-[10.5px] font-bold uppercase tracking-[0.12em]', isToday ? 'text-accent-ink' : 'text-ink-3')}>
                  {isToday ? 'Today' : weekdayShort(d.date)}
                </span>
              </li>
            );
          })}
        </ol>
      </div>
      <ul className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-line pt-3 text-[11.5px] text-ink-3">
        <li className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full border-[2.5px] border-accent" aria-hidden /> Logged
        </li>
        <li className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-gold" aria-hidden /> Session
        </li>
        <li className="flex items-center gap-1.5 text-ink-2">
          <IconShield size={16} /> {SHIELD_TIP}
        </li>
      </ul>
    </div>
  );
}

/** The 7 dates ending at `end`, oldest first. */
export function weekEnding(end: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(end, i - 6));
}
