'use client';

import type { KeyboardEvent, ReactNode } from 'react';
import { MUSCLE_LABEL, MUSCLES, type Muscle } from '../../lib/client/muscles';

function heat(sets: number, max: number): string {
  if (sets <= 0 || max <= 0) return 'var(--surface)';
  const pct = Math.round(24 + 68 * Math.min(1, sets / max));
  return `color-mix(in oklab, var(--accent) ${pct}%, var(--surface))`;
}

interface RegionProps {
  muscle: Muscle;
  sets: Record<Muscle, number>;
  max: number;
  selected: Muscle | null;
  onSelect: (muscle: Muscle | null) => void;
  children: ReactNode;
}

function Region({ muscle, sets, max, selected, onSelect, children }: RegionProps) {
  const n = sets[muscle];
  const on = selected === muscle;
  const toggle = () => onSelect(on ? null : muscle);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggle();
    }
  };
  return (
    <g
      className="muscle hover:!transform-none focus-visible:!transform-none hover:brightness-110"
      role="button"
      tabIndex={0}
      aria-pressed={on}
      aria-label={`${MUSCLE_LABEL[muscle]}: ${n} set${n === 1 ? '' : 's'} in the last 7 days`}
      data-on={on}
      fill={heat(n, max)}
      stroke={on ? 'var(--ink)' : n > 0 ? 'color-mix(in oklab, var(--accent) 68%, var(--ink))' : 'var(--line-strong)'}
      strokeWidth={on ? 1.8 : 1}
      strokeDasharray={n > 0 || on ? undefined : '2.5 2.5'}
      style={{
        transition: 'fill 220ms var(--ease-out), stroke 160ms ease-out, filter 180ms ease-out',
        filter: on ? 'drop-shadow(0 0 6px color-mix(in oklab, var(--accent) 45%, transparent))' : undefined,
      }}
      onClick={toggle}
      onKeyDown={onKey}
    >
      <title>{`${MUSCLE_LABEL[muscle]} · ${n} set${n === 1 ? '' : 's'} / 7d`}</title>
      {children}
    </g>
  );
}

/** Sleek architectural silhouette shared by front and rear anatomical diagrams. */
function Silhouette() {
  return (
    <g fill="var(--sunken)" stroke="var(--line-strong)" strokeWidth={1.15} strokeLinejoin="round" strokeLinecap="round">
      {/* head & neck */}
      <path d="M60 7c-5.5 0-9.5 4.2-9.5 10.2 0 4.6 2.6 8.3 5.2 9.4l-.6 6.2L40 37.5c-5.6 1.8-9.2 6.4-10.6 13.5l-5.6 31-4.8 27.5c-.8 4.2.4 7.5 3.4 7.8 2.6.2 4.3-2 5.2-6.2l5.8-24.6 4.4-21.5 2.4 26.5c.6 9.5-.5 17.5-1.2 24.5l-.8 38.5c-.4 14.5 1 28.5 3.2 44.5l1.6 16.5c.4 4.2 1.8 7 5.2 7 3.4 0 5.2-2.6 5.4-7l1.8-24.5 2.4-29.5 1.8-28h.8l1.8 28 2.4 29.5 1.8 24.5c.2 4.4 2 7 5.4 7 3.4 0 4.8-2.8 5.2-7l1.6-16.5c2.2-16 3.6-30 3.2-44.5l-.8-38.5c-.7-7-1.8-15-1.2-24.5l2.4-26.5 4.4 21.5 5.8 24.6c.9 4.2 2.6 6.4 5.2 6.2 3-.3 4.2-3.6 3.4-7.8L96.2 82l-5.6-31c-1.4-7.1-5-11.7-10.6-13.5l-15.1-4.7-.6-6.2c2.6-1.1 5.2-4.8 5.2-9.4C69.5 11.2 65.5 7 60 7Z" />
    </g>
  );
}

/**
 * Clickable front / rear muscle heatmap. Fill strength = 7-day working sets.
 */
export function MuscleMap({
  sets,
  selected,
  onSelect,
}: {
  sets: Record<Muscle, number>;
  selected: Muscle | null;
  onSelect: (muscle: Muscle | null) => void;
}) {
  const max = Math.max(1, ...MUSCLES.map((m) => sets[m]));
  const shared = { sets, max, selected, onSelect };
  return (
    <div className="grid grid-cols-2 gap-3">
      <figure className="m-0">
        <svg viewBox="0 0 120 232" className="mx-auto block h-auto w-full max-w-[186px]" role="group" aria-label="Front of body">
          <Silhouette />
          <Region muscle="shoulders" {...shared}>
            <path d="M40.5 39.5c-5.2 1.2-9 5.5-9.8 11.2-.5 3.6.5 6.8 3.2 8.2 3.2 1.5 6.5-.5 8.2-4.5 1.4-3.4 1.8-9.2-1.6-14.9Z" />
            <path d="M79.5 39.5c5.2 1.2 9 5.5 9.8 11.2.5 3.6-.5 6.8-3.2 8.2-3.2 1.5-6.5-.5-8.2-4.5-1.4-3.4-1.8-9.2 1.6-14.9Z" />
          </Region>
          <Region muscle="chest" {...shared}>
            <path d="M43 43c5.5-2.6 11.5-2.4 15.8.2v15.4c-5.4 3.4-12.2 2.8-16.4-1.2-.8-4.8-.6-9.8.6-14.4Z" />
            <path d="M77 43c-5.5-2.6-11.5-2.4-15.8.2v15.4c5.4 3.4 12.2 2.8 16.4-1.2.8-4.8.6-9.8-.6-14.4Z" />
          </Region>
          <Region muscle="biceps" {...shared}>
            <path d="M31.2 61c-3.2 1.5-5.6 6.2-6.2 12.8-.6 5.8.4 11 3.4 12.2 3 1.1 6-2.8 6.8-9.4.8-6.4-.4-13.2-4-15.6Z" />
            <path d="M88.8 61c3.2 1.5 5.6 6.2 6.2 12.8.6 5.8-.4 11-3.4 12.2-3 1.1-6-2.8-6.8-9.4-.8-6.4.4-13.2 4-15.6Z" />
          </Region>
          <Region muscle="core" {...shared}>
            <path d="M47.5 64c4.5 2.4 20.5 2.4 25 0l-1.5 39.5c-5.8 3.2-16.2 3.2-22 0L47.5 64Z" />
          </Region>
          <Region muscle="quads" {...shared}>
            <path d="M41.5 114c5.5-2.8 11.8-2.4 16.3.8l-1.6 41c-3.8 5.2-10.2 5.2-13.8-.4-2-13.5-2.4-27.5-.9-41.4Z" />
            <path d="M78.5 114c-5.5-2.8-11.8-2.4-16.3.8l1.6 41c3.8 5.2 10.2 5.2 13.8-.4 2-13.5 2.4-27.5.9-41.4Z" />
          </Region>
          <Region muscle="calves" {...shared}>
            <path d="M44.5 170c3.6-2.2 8.2-1.8 10.2 2.4 1.6 7.5 1 18-1.4 27.6-1.8 3.5-5.8 3.5-7.6-.2-2.2-9.2-2.6-20.4-1.2-29.8Z" />
            <path d="M75.5 170c-3.6-2.2-8.2-1.8-10.2 2.4-1.6 7.5-1 18 1.4 27.6 1.8 3.5 5.8 3.5 7.6-.2 2.2-9.2 2.6-20.4 1.2-29.8Z" />
          </Region>
        </svg>
        <figcaption className="mt-1.5 text-center text-[10px] font-bold uppercase tracking-[0.14em] text-ink-3">Front</figcaption>
      </figure>

      <figure className="m-0">
        <svg viewBox="0 0 120 232" className="mx-auto block h-auto w-full max-w-[186px]" role="group" aria-label="Back of body">
          <Silhouette />
          <Region muscle="shoulders" {...shared}>
            <path d="M40.5 39.5c-5.2 1.2-9 5.5-9.8 11.2-.5 3.6.5 6.8 3.2 8.2 3.2 1.5 6.5-.5 8.2-4.5 1.4-3.4 1.8-9.2-1.6-14.9Z" />
            <path d="M79.5 39.5c5.2 1.2 9 5.5 9.8 11.2.5 3.6-.5 6.8-3.2 8.2-3.2 1.5-6.5-.5-8.2-4.5-1.4-3.4-1.8-9.2 1.6-14.9Z" />
          </Region>
          <Region muscle="back" {...shared}>
            <path d="M44 39.5c5.2-3.2 26.8-3.2 32 0l4.2 21-6.8 37c-6.4 3.4-20.4 3.4-26.8 0l-6.8-37 4.2-21Z" />
          </Region>
          <Region muscle="triceps" {...shared}>
            <path d="M31.2 61c-3.2 1.5-5.6 6.2-6.2 12.8-.6 5.8.4 11 3.4 12.2 3 1.1 6-2.8 6.8-9.4.8-6.4-.4-13.2-4-15.6Z" />
            <path d="M88.8 61c3.2 1.5 5.6 6.2 6.2 12.8.6 5.8-.4 11-3.4 12.2-3 1.1-6-2.8-6.8-9.4-.8-6.4.4-13.2 4-15.6Z" />
          </Region>
          <Region muscle="glutes" {...shared}>
            <path d="M42.5 104c5-2.2 11.8-1.8 16.5 1.6v14.8c-4.5 3.8-12 3.8-16.8-.4-1.6-5.2-1.4-11 .3-16Z" />
            <path d="M77.5 104c-5-2.2-11.8-1.8-16.5 1.6v14.8c4.5 3.8 12 3.8 16.8-.4 1.6-5.2 1.4-11-.3-16Z" />
          </Region>
          <Region muscle="hamstrings" {...shared}>
            <path d="M42 126c5-2.2 11.2-2 15.6.5l-1.2 32.5c-3.6 4.4-9.6 4.4-13-.5-1.6-10.5-2-21.5-1.4-32.5Z" />
            <path d="M78 126c-5-2.2-11.2-2-15.6.5l1.2 32.5c3.6 4.4 9.6 4.4 13-.5 1.6-10.5 2-21.5 1.4-32.5Z" />
          </Region>
          <Region muscle="calves" {...shared}>
            <path d="M44 168c4-2.4 8.8-1.8 10.8 2.8 1.6 8 1 19-1.4 29-2 3.6-6.2 3.6-8-.4-2.4-9.6-2.8-21.4-1.4-31.4Z" />
            <path d="M76 168c-4-2.4-8.8-1.8-10.8 2.8-1.6 8-1 19 1.4 29 2 3.6 6.2 3.6 8-.4 2.4-9.6 2.8-21.4 1.4-31.4Z" />
          </Region>
        </svg>
        <figcaption className="mt-1.5 text-center text-[10px] font-bold uppercase tracking-[0.14em] text-ink-3">Back</figcaption>
      </figure>
    </div>
  );
}
