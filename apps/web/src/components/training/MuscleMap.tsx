'use client';

import type { KeyboardEvent, ReactNode } from 'react';
import { MUSCLE_LABEL, MUSCLES, type Muscle } from '../../lib/client/muscles';

function heat(sets: number, max: number): string {
  if (sets <= 0 || max <= 0) return 'var(--surface)';
  const pct = Math.round(22 + 70 * Math.min(1, sets / max));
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
      className="muscle"
      role="button"
      tabIndex={0}
      aria-pressed={on}
      aria-label={`${MUSCLE_LABEL[muscle]}: ${n} set${n === 1 ? '' : 's'} in the last 7 days`}
      data-on={on}
      fill={heat(n, max)}
      stroke={n > 0 ? 'color-mix(in oklab, var(--accent) 70%, var(--ink))' : 'var(--line-strong)'}
      strokeWidth={1}
      strokeDasharray={n > 0 ? undefined : '2.5 2.5'}
      onClick={toggle}
      onKeyDown={onKey}
    >
      <title>{`${MUSCLE_LABEL[muscle]} · ${n} set${n === 1 ? '' : 's'} / 7 d`}</title>
      {children}
    </g>
  );
}

/** The un-clickable body outline both views share. */
function Body() {
  return (
    <g fill="var(--sunken)" stroke="var(--line-strong)" strokeWidth={1.2} strokeLinejoin="round">
      <circle cx={60} cy={17} r={11} />
      <path d="M54 27h12v8H54z" />
      {/* torso */}
      <path d="M38 38q22-7 44 0l3 10-4 46q-1 16-2 22H41q-1-6-2-22l-4-46z" />
      {/* arms */}
      <path d="M36 40q-10 3-12 16l-4 32q-3 14-3 30l-1 12q0 5 4 5t5-5l3-12q5-16 6-30l5-30z" />
      <path d="M84 40q10 3 12 16l4 32q3 14 3 30l1 12q0 5-4 5t-5-5l-3-12q-5-16-6-30l-5-30z" />
      {/* legs */}
      <path d="M40 114h20l-1 44q-1 14-3 26l-2 40q0 8 2 14h-13q-3-22-4-40-3-20-2-40z" />
      <path d="M80 114H60l1 44q1 14 3 26l2 40q0 8-2 14h13q3-22 4-40 3-20 2-40z" />
    </g>
  );
}

/**
 * Clickable front / rear muscle heatmap. Fill strength = working sets in the last 7 days (server-counted).
 * A dashed outline means no sets were recorded — it is not a judgement.
 */
export function MuscleMap({ sets, selected, onSelect }: { sets: Record<Muscle, number>; selected: Muscle | null; onSelect: (muscle: Muscle | null) => void }) {
  const max = Math.max(1, ...MUSCLES.map((m) => sets[m]));
  const shared = { sets, max, selected, onSelect };
  return (
    <div className="grid grid-cols-2 gap-2">
      <figure className="m-0">
        <svg viewBox="0 0 120 244" className="mx-auto block h-auto w-full max-w-[190px]" role="group" aria-label="Front of body">
          <Body />
          <Region muscle="shoulders" {...shared}>
            <ellipse cx={33.5} cy={49} rx={8.5} ry={8} />
            <ellipse cx={86.5} cy={49} rx={8.5} ry={8} />
          </Region>
          <Region muscle="chest" {...shared}>
            <path d="M43 44q9-3 16 0v16q-9 6-17 0z" />
            <path d="M77 44q-9-3-16 0v16q9 6 17 0z" />
          </Region>
          <Region muscle="biceps" {...shared}>
            <ellipse cx={27.5} cy={74} rx={6} ry={13} />
            <ellipse cx={92.5} cy={74} rx={6} ry={13} />
          </Region>
          <Region muscle="core" {...shared}>
            <path d="M48 67q12 5 24 0l-1 40q-11 5-22 0z" />
          </Region>
          <Region muscle="quads" {...shared}>
            <path d="M42 120q8-4 16 0l-1 40q-6 7-12 0-4-20-3-40z" />
            <path d="M78 120q-8-4-16 0l1 40q6 7 12 0 4-20 3-40z" />
          </Region>
          <Region muscle="calves" {...shared}>
            <ellipse cx={48} cy={200} rx={6} ry={18} />
            <ellipse cx={72} cy={200} rx={6} ry={18} />
          </Region>
        </svg>
        <figcaption className="mt-1 text-center text-[10px] font-bold uppercase tracking-[0.14em] text-ink-3">Front</figcaption>
      </figure>
      <figure className="m-0">
        <svg viewBox="0 0 120 244" className="mx-auto block h-auto w-full max-w-[190px]" role="group" aria-label="Back of body">
          <Body />
          <Region muscle="shoulders" {...shared}>
            <ellipse cx={33.5} cy={49} rx={8.5} ry={8} />
            <ellipse cx={86.5} cy={49} rx={8.5} ry={8} />
          </Region>
          <Region muscle="back" {...shared}>
            <path d="M44 41q16-5 32 0l4 22-6 36q-14 5-28 0l-6-36z" />
          </Region>
          <Region muscle="triceps" {...shared}>
            <ellipse cx={27.5} cy={74} rx={6} ry={13} />
            <ellipse cx={92.5} cy={74} rx={6} ry={13} />
          </Region>
          <Region muscle="glutes" {...shared}>
            <ellipse cx={50.5} cy={117} rx={9.5} ry={10} />
            <ellipse cx={69.5} cy={117} rx={9.5} ry={10} />
          </Region>
          <Region muscle="hamstrings" {...shared}>
            <path d="M42 131q8-3 16 0l-1 34q-6 6-12 0-3-16-3-34z" />
            <path d="M78 131q-8-3-16 0l1 34q6 6 12 0 3-16 3-34z" />
          </Region>
          <Region muscle="calves" {...shared}>
            <ellipse cx={48} cy={200} rx={6.5} ry={18} />
            <ellipse cx={72} cy={200} rx={6.5} ry={18} />
          </Region>
        </svg>
        <figcaption className="mt-1 text-center text-[10px] font-bold uppercase tracking-[0.14em] text-ink-3">Back</figcaption>
      </figure>
    </div>
  );
}
