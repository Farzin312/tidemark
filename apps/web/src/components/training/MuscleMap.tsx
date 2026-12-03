'use client';

import { useId, type KeyboardEvent, type ReactNode } from 'react';
import { MUSCLE_LABEL, MUSCLES, type Muscle } from '../../lib/client/muscles';

export type MuscleHeatTier = 'untrained' | 'maintenance' | 'target' | 'high';

export function muscleHeatTier(sets: number): MuscleHeatTier {
  if (sets >= 15) return 'high';
  if (sets >= 6) return 'target';
  if (sets >= 1) return 'maintenance';
  return 'untrained';
}

export const MUSCLE_TIER_LABEL: Record<MuscleHeatTier, string> = {
  untrained: 'Untrained',
  maintenance: 'Maintenance',
  target: 'Target zone',
  high: 'High volume',
};

function regionStyle(direct: number, indirect: number, hatchId: string): { fill: string; stroke: string; dash?: string } {
  const tier = muscleHeatTier(direct);
  if (tier === 'high') {
    return {
      fill: 'var(--coral)',
      stroke: 'color-mix(in oklab, var(--coral) 72%, var(--ink))',
    };
  }
  if (tier === 'target') {
    return {
      fill: 'var(--accent)',
      stroke: 'color-mix(in oklab, var(--accent) 70%, var(--ink))',
    };
  }
  if (tier === 'maintenance') {
    return {
      fill: 'color-mix(in oklab, var(--accent) 28%, var(--surface))',
      stroke: 'color-mix(in oklab, var(--accent) 56%, var(--line-strong))',
    };
  }
  if (indirect > 0) {
    return {
      fill: `url(#${hatchId})`,
      stroke: 'color-mix(in oklab, var(--accent) 44%, var(--line-strong))',
      dash: '3 2',
    };
  }
  return {
    fill: 'var(--surface)',
    stroke: 'var(--line-strong)',
    dash: '2.5 2.5',
  };
}

interface RegionProps {
  muscle: Muscle;
  sets: Record<Muscle, number>;
  secondarySets?: Record<Muscle, number>;
  hatchId: string;
  selected: Muscle | null;
  onSelect: (muscle: Muscle | null) => void;
  children: ReactNode;
}

function Region({ muscle, sets, secondarySets, hatchId, selected, onSelect, children }: RegionProps) {
  const direct = sets[muscle];
  const indirect = secondarySets?.[muscle] ?? 0;
  const on = selected === muscle;
  const style = regionStyle(direct, indirect, hatchId);
  const toggle = () => onSelect(on ? null : muscle);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggle();
    }
  };
  const indirectText = indirect > 0 ? `, plus ${indirect} indirect` : '';
  const titleText = `${MUSCLE_LABEL[muscle]} · ${direct} direct set${direct === 1 ? '' : 's'}${indirect > 0 ? ` · +${indirect} indirect` : ''} / 7d`;

  return (
    <g
      className="muscle data-[on=true]:stroke-coral-ink data-[on=true]:stroke-[2.5] hover:!transform-none focus-visible:!transform-none motion-reduce:transition-none"
      role="button"
      tabIndex={0}
      aria-pressed={on}
      aria-label={`${MUSCLE_LABEL[muscle]}: ${direct} direct set${direct === 1 ? '' : 's'}${indirectText} in the last 7 days (${MUSCLE_TIER_LABEL[muscleHeatTier(direct)]})`}
      data-on={on}
      fill={style.fill}
      stroke={style.stroke}
      strokeWidth={1}
      strokeDasharray={on ? undefined : style.dash}
      onClick={toggle}
      onKeyDown={onKey}
    >
      <title>{titleText}</title>
      {children}
    </g>
  );
}

/** Flat diagonal hatch pattern for indirect-only muscles (solid strokes, zero gradients). */
function IndirectHatchDef({ id }: { id: string }) {
  return (
    <defs>
      <pattern id={id} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="6" height="6" fill="var(--surface)" />
        <line x1="0" y1="0" x2="0" y2="6" stroke="var(--accent)" strokeOpacity="0.34" strokeWidth="2.2" />
      </pattern>
    </defs>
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

const LEGEND_SWATCHES: Array<{ key: MuscleHeatTier; label: string; bg: string; border: string; dashed?: boolean }> = [
  { key: 'untrained', label: '0 Untrained', bg: 'var(--surface)', border: 'var(--line-strong)', dashed: true },
  { key: 'maintenance', label: '1–5 Maint', bg: 'color-mix(in oklab, var(--accent) 28%, var(--surface))', border: 'color-mix(in oklab, var(--accent) 56%, var(--line-strong))' },
  { key: 'target', label: '6–14 Target', bg: 'var(--accent)', border: 'var(--accent)' },
  { key: 'high', label: '15+ High', bg: 'var(--coral)', border: 'var(--coral)' },
];

/**
 * Clickable front / rear anatomical muscle heatmap.
 * 4-tier flat Cobalt & Tangerine heat scale (zero green, zero gradients).
 */
export function MuscleMap({
  sets,
  secondarySets,
  selected,
  onSelect,
}: {
  sets: Record<Muscle, number>;
  secondarySets?: Record<Muscle, number>;
  selected: Muscle | null;
  onSelect: (muscle: Muscle | null) => void;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const frontHatch = `muscle-ind-front-${uid}`;
  const backHatch = `muscle-ind-back-${uid}`;
  const hasIndirectOnly = Boolean(secondarySets && MUSCLES.some((m) => sets[m] === 0 && (secondarySets[m] ?? 0) > 0));
  const sharedFront = { sets, secondarySets, hatchId: frontHatch, selected, onSelect };
  const sharedBack = { sets, secondarySets, hatchId: backHatch, selected, onSelect };

  return (
    <div>
      <div className="grid grid-cols-2 gap-3">
        <figure className="m-0">
          <svg viewBox="0 0 120 232" className="mx-auto block h-auto w-full max-w-[186px]" role="group" aria-label="Front of body">
            <IndirectHatchDef id={frontHatch} />
            <Silhouette />
            <Region muscle="shoulders" {...sharedFront}>
              <path d="M40.5 39.5c-5.2 1.2-9 5.5-9.8 11.2-.5 3.6.5 6.8 3.2 8.2 3.2 1.5 6.5-.5 8.2-4.5 1.4-3.4 1.8-9.2-1.6-14.9Z" />
              <path d="M79.5 39.5c5.2 1.2 9 5.5 9.8 11.2.5 3.6-.5 6.8-3.2 8.2-3.2 1.5-6.5-.5-8.2-4.5-1.4-3.4-1.8-9.2 1.6-14.9Z" />
            </Region>
            <Region muscle="chest" {...sharedFront}>
              <path d="M43 43c5.5-2.6 11.5-2.4 15.8.2v15.4c-5.4 3.4-12.2 2.8-16.4-1.2-.8-4.8-.6-9.8.6-14.4Z" />
              <path d="M77 43c-5.5-2.6-11.5-2.4-15.8.2v15.4c5.4 3.4 12.2 2.8 16.4-1.2.8-4.8.6-9.8-.6-14.4Z" />
            </Region>
            <Region muscle="biceps" {...sharedFront}>
              <path d="M31.2 61c-3.2 1.5-5.6 6.2-6.2 12.8-.6 5.8.4 11 3.4 12.2 3 1.1 6-2.8 6.8-9.4.8-6.4-.4-13.2-4-15.6Z" />
              <path d="M88.8 61c3.2 1.5 5.6 6.2 6.2 12.8.6 5.8-.4 11-3.4 12.2-3 1.1-6-2.8-6.8-9.4-.8-6.4.4-13.2 4-15.6Z" />
            </Region>
            <Region muscle="core" {...sharedFront}>
              <path d="M47.5 64c4.5 2.4 20.5 2.4 25 0l-1.5 39.5c-5.8 3.2-16.2 3.2-22 0L47.5 64Z" />
            </Region>
            <Region muscle="quads" {...sharedFront}>
              <path d="M41.5 114c5.5-2.8 11.8-2.4 16.3.8l-1.6 41c-3.8 5.2-10.2 5.2-13.8-.4-2-13.5-2.4-27.5-.9-41.4Z" />
              <path d="M78.5 114c-5.5-2.8-11.8-2.4-16.3.8l1.6 41c3.8 5.2 10.2 5.2 13.8-.4 2-13.5 2.4-27.5.9-41.4Z" />
            </Region>
            <Region muscle="calves" {...sharedFront}>
              <path d="M44.5 170c3.6-2.2 8.2-1.8 10.2 2.4 1.6 7.5 1 18-1.4 27.6-1.8 3.5-5.8 3.5-7.6-.2-2.2-9.2-2.6-20.4-1.2-29.8Z" />
              <path d="M75.5 170c-3.6-2.2-8.2-1.8-10.2 2.4-1.6 7.5-1 18 1.4 27.6 1.8 3.5 5.8 3.5 7.6-.2 2.2-9.2 2.6-20.4 1.2-29.8Z" />
            </Region>
          </svg>
          <figcaption className="mt-1.5 text-center text-[12px] font-semibold uppercase tracking-[0.12em] text-ink-3">Front</figcaption>
        </figure>

        <figure className="m-0">
          <svg viewBox="0 0 120 232" className="mx-auto block h-auto w-full max-w-[186px]" role="group" aria-label="Back of body">
            <IndirectHatchDef id={backHatch} />
            <Silhouette />
            <Region muscle="shoulders" {...sharedBack}>
              <path d="M40.5 39.5c-5.2 1.2-9 5.5-9.8 11.2-.5 3.6.5 6.8 3.2 8.2 3.2 1.5 6.5-.5 8.2-4.5 1.4-3.4 1.8-9.2-1.6-14.9Z" />
              <path d="M79.5 39.5c5.2 1.2 9 5.5 9.8 11.2.5 3.6-.5 6.8-3.2 8.2-3.2 1.5-6.5-.5-8.2-4.5-1.4-3.4-1.8-9.2 1.6-14.9Z" />
            </Region>
            <Region muscle="back" {...sharedBack}>
              <path d="M44 39.5c5.2-3.2 26.8-3.2 32 0l4.2 21-6.8 37c-6.4 3.4-20.4 3.4-26.8 0l-6.8-37 4.2-21Z" />
            </Region>
            <Region muscle="triceps" {...sharedBack}>
              <path d="M31.2 61c-3.2 1.5-5.6 6.2-6.2 12.8-.6 5.8.4 11 3.4 12.2 3 1.1 6-2.8 6.8-9.4.8-6.4-.4-13.2-4-15.6Z" />
              <path d="M88.8 61c3.2 1.5 5.6 6.2 6.2 12.8.6 5.8-.4 11-3.4 12.2-3 1.1-6-2.8-6.8-9.4-.8-6.4.4-13.2 4-15.6Z" />
            </Region>
            <Region muscle="glutes" {...sharedBack}>
              <path d="M42.5 104c5-2.2 11.8-1.8 16.5 1.6v14.8c-4.5 3.8-12 3.8-16.8-.4-1.6-5.2-1.4-11 .3-16Z" />
              <path d="M77.5 104c-5-2.2-11.8-1.8-16.5 1.6v14.8c4.5 3.8 12 3.8 16.8-.4 1.6-5.2 1.4-11-.3-16Z" />
            </Region>
            <Region muscle="hamstrings" {...sharedBack}>
              <path d="M42 126c5-2.2 11.2-2 15.6.5l-1.2 32.5c-3.6 4.4-9.6 4.4-13-.5-1.6-10.5-2-21.5-1.4-32.5Z" />
              <path d="M78 126c-5-2.2-11.2-2-15.6.5l1.2 32.5c3.6 4.4 9.6 4.4 13-.5 1.6-10.5 2-21.5 1.4-32.5Z" />
            </Region>
            <Region muscle="calves" {...sharedBack}>
              <path d="M44 168c4-2.4 8.8-1.8 10.8 2.8 1.6 8 1 19-1.4 29-2 3.6-6.2 3.6-8-.4-2.4-9.6-2.8-21.4-1.4-31.4Z" />
              <path d="M76 168c-4-2.4-8.8-1.8-10.8 2.8-1.6 8 1 19 1.4 29 2 3.6 6.2 3.6 8-.4 2.4-9.6 2.8-21.4 1.4-31.4Z" />
            </Region>
          </svg>
          <figcaption className="mt-1.5 text-center text-[12px] font-semibold uppercase tracking-[0.12em] text-ink-3">Back</figcaption>
        </figure>
      </div>

      {/* Flat 4-tier volume heat legend */}
      <ul className="mt-4 flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 border-t border-line pt-3" aria-label="Weekly set volume heat scale">
        {LEGEND_SWATCHES.map((swatch) => (
          <li key={swatch.key} className="inline-flex items-center gap-1.5 text-[12px] text-ink-2">
            <span
              aria-hidden
              className="inline-block h-3 w-3 shrink-0 rounded-[4px]"
              style={{
                background: swatch.bg,
                border: swatch.dashed ? `1.5px dashed ${swatch.border}` : `1px solid ${swatch.border}`,
              }}
            />
            <span className="num">{swatch.label}</span>
          </li>
        ))}
        {hasIndirectOnly ? (
          <li className="inline-flex items-center gap-1.5 text-[12px] text-ink-3">
            <span
              aria-hidden
              className="inline-block h-3 w-3 shrink-0 rounded-[4px] border border-dashed border-accent/60 bg-accent-soft"
            />
            <span>Indirect</span>
          </li>
        ) : null}
      </ul>
    </div>
  );
}
