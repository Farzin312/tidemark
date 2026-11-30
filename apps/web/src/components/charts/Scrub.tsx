'use client';

import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { cx } from '../ui/kit';

/**
 * Hover / drag / arrow-key scrubbing for an SVG chart.
 *
 * The chart is drawn in view-box units (`width` × `height`); `xs` holds the x position of every data point.
 * `children(active)` draws the marks (and its own crosshair, if it wants one); `tip(index)` fills the tooltip,
 * which follows the active point on a spring.
 */
export function ScrubChart({
  width,
  height,
  xs,
  children,
  tip,
  label,
  className,
  tipY = 0,
  stretch = false,
}: {
  width: number;
  height: number;
  xs: readonly number[];
  children: (active: number | null) => ReactNode;
  tip: (index: number) => ReactNode;
  label: string;
  className?: string;
  /** Tooltip offset from the top of the chart, in px. */
  tipY?: number;
  /** Stretch to the container instead of preserving the aspect ratio (sparklines). */
  stretch?: boolean;
}) {
  const [active, setActive] = useState<number | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState(0);

  const nearest = useCallback(
    (clientX: number) => {
      const el = boxRef.current;
      if (!el || xs.length === 0) return null;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0) return null;
      setBox(rect.width);
      const vx = ((clientX - rect.left) / rect.width) * width;
      let best = 0;
      let dist = Infinity;
      xs.forEach((x, i) => {
        const d = Math.abs(x - vx);
        if (d < dist) {
          dist = d;
          best = i;
        }
      });
      return best;
    },
    [xs, width],
  );

  const onMove = (e: PointerEvent) => setActive(nearest(e.clientX));
  const onKey = (e: KeyboardEvent) => {
    if (xs.length === 0) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      setBox(boxRef.current?.getBoundingClientRect().width ?? 0);
      setActive((a) => Math.max(0, Math.min(xs.length - 1, (a ?? xs.length - 1) + (e.key === 'ArrowRight' ? 1 : -1))));
    } else if (e.key === 'Escape') setActive(null);
  };

  const x = active !== null ? ((xs[active] ?? 0) / width) * box : 0;
  // Keep the tooltip inside the chart: anchor left, centre or right depending on where the point sits.
  const anchor = box > 0 && x > box * 0.72 ? '-100%' : box > 0 && x < box * 0.28 ? '0%' : '-50%';
  const nudge = anchor === '-100%' ? -10 : anchor === '0%' ? 10 : 0;

  return (
    <div
      ref={boxRef}
      className={cx('scrub relative select-none outline-none focus-visible:ring-2 focus-visible:ring-accent/50', className)}
      tabIndex={xs.length > 0 ? 0 : -1}
      role="group"
      aria-label={`${label}. Hover, drag or use the arrow keys to read values.`}
      onPointerMove={onMove}
      onPointerDown={onMove}
      onPointerLeave={() => setActive(null)}
      onBlur={() => setActive(null)}
      onKeyDown={onKey}
    >
      <svg viewBox={`0 0 ${width} ${height}`} className="block h-auto w-full" style={stretch ? { height: '100%' } : undefined} preserveAspectRatio={stretch ? 'none' : 'xMidYMid meet'} role="img" aria-label={label}>
        {children(active)}
      </svg>
      {active !== null ? (
        <div className="chart-tip" role="status" style={{ transform: `translate(calc(${x + nudge}px + ${anchor}), ${tipY}px)` }}>
          {tip(active)}
        </div>
      ) : null}
    </div>
  );
}
