'use client';

import type { CSSProperties, KeyboardEvent, ReactNode } from 'react';
import { arcLength, arcPath, polar } from '../../lib/client/geometry';

export interface WheelDay {
  position: number;
  name: string;
  focus?: string | null;
}

/**
 * Training Cycle Wheel: one arc per session in the rotation.
 * Sequence-based with a marked next session, smooth `.arc-draw` reveal, and full keyboard navigation.
 */
export function CycleWheel({
  days,
  next,
  size = 220,
  center,
  onPick,
  picked,
}: {
  days: readonly WheelDay[];
  /** 1-based position of the next session; null when there is no plan. */
  next: number | null;
  size?: number;
  center?: ReactNode;
  onPick?: (position: number) => void;
  picked?: number | null;
}) {
  const n = days.length;
  const c = 110;
  const r = 88;
  const gap = n > 1 ? 6 : 0;
  const step = 360 / Math.max(1, n);

  const handleKey = (position: number) => (event: KeyboardEvent<SVGGElement>) => {
    if (!onPick) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onPick(position);
    }
  };

  return (
    <div
      className="relative mx-auto"
      style={{ width: size, maxWidth: '100%' }}
    >
      <svg
        viewBox="0 0 220 220"
        className="block w-full overflow-visible"
        role={onPick ? 'group' : 'img'}
        aria-label={n === 0 ? 'No rotation set up' : `Rotation of ${n} sessions${next ? `, session ${next} is next` : ''}`}
      >
        {n === 0 ? <circle cx={c} cy={c} r={r} fill="none" stroke="var(--line-strong)" strokeWidth={14} strokeDasharray="2 8" /> : null}
        {days.map((d, i) => {
          const start = i * step + gap / 2;
          const end = (i + 1) * step - gap / 2;
          const sweep = Math.max(1, end - start);
          const len = arcLength(r, sweep);
          const dPath = arcPath(c, c, r, start, end);
          const done = next !== null && d.position < next;
          const isNext = next !== null && d.position === next;
          const isPicked = picked === d.position;
          const midAngle = (start + end) / 2;
          const mid = polar(c, c, r, midAngle);
          const lab = polar(c, c, r - 23, midAngle);
          const interactive = Boolean(onPick);
          const status = isNext ? 'next' : done ? 'done this cycle' : 'upcoming';
          return (
            <g
              key={d.position}
              onClick={onPick ? () => onPick(d.position) : undefined}
              onKeyDown={interactive ? handleKey(d.position) : undefined}
              role={interactive ? 'button' : undefined}
              tabIndex={interactive ? 0 : undefined}
              aria-pressed={interactive ? isPicked : undefined}
              aria-label={interactive ? `Session ${d.position}: ${d.name}, ${status}` : undefined}
              className={interactive ? 'cursor-pointer outline-none transition-opacity duration-150 hover:opacity-85 focus-visible:outline-2 focus-visible:outline-cobalt' : undefined}
            >
              <title>{`${d.position}. ${d.name}${d.focus ? ` — ${d.focus}` : ''} (${status})`}</title>
              {interactive && <path d={dPath} fill="none" stroke="transparent" strokeWidth={44} />}
              <path
                d={dPath}
                fill="none"
                stroke="var(--line)"
                strokeWidth={isPicked ? 19 : 14}
                strokeLinecap="butt"
              />
              {done ? (
                <path
                  className="arc-draw"
                  d={dPath}
                  fill="none"
                  stroke="var(--cobalt)"
                  strokeWidth={isPicked ? 19 : 14}
                  strokeLinecap="butt"
                  strokeDasharray={`${len} ${len}`}
                  strokeDashoffset={0}
                  opacity={0.82}
                  style={{ ['--len' as string]: len, animationDelay: `${i * 55}ms` } as CSSProperties}
                />
              ) : null}
              {isNext ? (
                <>
                  <path
                    className="arc-draw"
                    d={dPath}
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth={isPicked ? 19 : 14}
                    strokeLinecap="butt"
                    strokeDasharray={`${len} ${len}`}
                    strokeDashoffset={0}
                    style={{ ['--len' as string]: len, animationDelay: `${i * 55}ms` } as CSSProperties}
                  />
                  <path d="m-4 -4 5 4 -5 4" transform={`translate(${mid.x} ${mid.y}) rotate(${midAngle})`}
                    fill="none" stroke="var(--on-accent)" strokeWidth={2.5} strokeLinejoin="round" />
                </>
              ) : null}
              <text
                x={lab.x}
                y={lab.y}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={11}
                fontFamily="var(--font-mono)"
                fill={isNext ? 'var(--accent-ink)' : isPicked ? 'var(--ink)' : 'var(--ink-3)'}
                fontWeight={isNext || isPicked ? 700 : 500}
              >
                {d.position}
              </text>
            </g>
          );
        })}
      </svg>
      {center ? <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-12 text-center">{center}</div> : null}
    </div>
  );
}
