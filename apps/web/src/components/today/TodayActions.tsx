'use client';

import { Play, Plus } from 'lucide-react';
import Link from 'next/link';
import type { TodayDashboardDto } from '@cadence/contracts';
import type { HydrationDay } from '../../lib/client/api';
import type { ApiState } from '../../lib/client/hooks';
import { fluidName, fluidPours, useUnits } from '../../lib/client/units';
import { IconDrop } from '../ui/CadenceIcons';
import { cx, Skeleton } from '../ui/kit';
import { useWaterPour } from './HydrationStrip';

/**
 * Today's manual primary actions: one tap each, no typing and no Coach involved.
 *   `Log meal`   → the diary's Add food flow for this day (`/nutrition?date=…&add=1`).
 *   `+8 oz` / `+250 ml` water → written at once in the user's fluid unit, with an Undo receipt.
 *   `Start <day>` / `Resume` → the next planned (or running) session.
 * The Quick-Log bar below it stays the optional accelerator.
 *
 * `startClassName` lets a layout that already shows the session's own Start button (the Next-up slot on a wide
 * Atelier canvas) hide this one, e.g. `@3xl/today:hidden`.
 */
export function TodayActions({
  date,
  hydration,
  training,
  loading = false,
  startClassName,
  className,
}: {
  date: string;
  hydration: ApiState<HydrationDay>;
  training: TodayDashboardDto['training'] | null;
  /** The day is still loading: the training action is a placeholder until it is known. */
  loading?: boolean;
  startClassName?: string;
  className?: string;
}) {
  const units = useUnits();
  const water = useWaterPour(date, hydration);
  const pour = fluidPours(units, 1)[0];
  const active = training?.active_session ?? null;
  const next = training?.next_planned ?? null;
  const waterReady = units.ready && hydration.data !== null;

  return (
    <div role="group" aria-label="Log manually" className={cx('grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center', className)}>
      <Link href={`/nutrition?date=${date}&add=1`} className="btn btn-primary min-w-0">
        <Plus size={15} className="shrink-0" aria-hidden /> <span className="truncate">Log meal</span>
      </Link>
      {pour ? (
        <button
          type="button"
          className="btn tactile min-w-0"
          disabled={!waterReady || water.pouring}
          aria-label={`Add ${pour.amount} ${fluidName(units)} of water`}
          onClick={() => void water.pour(pour.ml)}
        >
          <IconDrop size={15} tone="cobalt" className="shrink-0" />
          <span className="truncate">{units.ready ? <span className="num">{pour.label}</span> : 'Water'}</span>
        </button>
      ) : null}
      {training ? (
        <Link href={active ? '/training?session=active' : '/training?start=1'} className={cx('btn btn-ink col-span-2 min-w-0', startClassName)}>
          <Play size={14} className="shrink-0" aria-hidden /> <span className="truncate">{active ? 'Resume workout' : next ? `Start ${next.day_name}` : 'Open Training'}</span>
        </Link>
      ) : loading ? (
        <Skeleton className={cx('col-span-2 h-11 !rounded-full sm:h-10 sm:w-36', startClassName)} />
      ) : null}
    </div>
  );
}
