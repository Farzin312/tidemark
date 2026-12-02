'use client';

import type { PlannedExerciseDto, WorkoutAdherenceDto } from '../../lib/client/api';
import { plannedTitle } from '../../lib/client/programs';
import { cx, Meter } from '../ui/kit';
import { ADHERENCE_CHIP, ADHERENCE_LABEL } from './plan';

/**
 * Actual versus prescribed for one session: `required_compliant_sets / required_prescribed_sets` and a
 * met / off target / incomplete mark per planned movement. Optional movements are listed but never lower it.
 */
export function AdherenceSummary({ adherence, plan }: { adherence: WorkoutAdherenceDto; plan: PlannedExerciseDto[] }) {
  const pct = adherence.adherence_fraction === null ? null : Math.round(adherence.adherence_fraction * 100);
  const extra = adherence.extra_working_set_indexes.length;
  return (
    <section aria-label="Adherence to the plan">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="eyebrow">Adherence</p>
        <p className="text-[13px] text-ink-2">
          <span className="num text-[18px] font-semibold text-accent-ink">
            {adherence.required_compliant_sets}/{adherence.required_prescribed_sets}
          </span>{' '}
          required sets on target
          {pct !== null ? (
            <>
              {' · '}
              <span className="num font-semibold text-ink">{pct}%</span>
            </>
          ) : null}
        </p>
      </div>
      {pct !== null && <div className="mt-2"><Meter value={adherence.required_compliant_sets} max={adherence.required_prescribed_sets} tone="accent" label="Required sets on target" /></div>}
      {adherence.movements.length > 0 ? (
        <ol className="mt-2 divide-y divide-line border-y border-line">
          {adherence.movements.map((m) => {
            const planned = plan[m.index];
            return (
              <li key={m.index} className="flex items-center justify-between gap-3 py-2">
                <span className="min-w-0">
                  <span className="block truncate text-[13.5px] font-medium text-ink">
                    {planned ? plannedTitle(planned) : `Movement ${m.index + 1}`}
                    {m.optional ? <span className="font-normal text-ink-3"> · Optional</span> : null}
                    {m.is_deload ? <span className="font-normal text-ink-3"> · Deload</span> : null}
                  </span>
                  <span className="num block text-[12px] text-ink-3">
                    {m.compliant_sets}/{m.prescribed_sets} on target · {m.completed_sets} logged
                    {m.per_side ? ` · left ${m.per_side.left.compliant}/${m.prescribed_sets} · right ${m.per_side.right.compliant}/${m.prescribed_sets}` : ''}
                  </span>
                </span>
                <span className={cx(ADHERENCE_CHIP[m.status], 'shrink-0')}>{ADHERENCE_LABEL[m.status]}</span>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="mt-1.5 text-[13px] text-ink-3">This session had no planned movements to compare against.</p>
      )}
      {extra > 0 ? (
        <p className="mt-1.5 text-[12px] text-ink-3">
          <span className="num">{extra}</span> extra working set{extra === 1 ? '' : 's'} beyond the plan.
        </p>
      ) : null}
    </section>
  );
}
