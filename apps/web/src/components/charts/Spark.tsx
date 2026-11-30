'use client';

import type { ReactNode } from 'react';
import { extent, linear, linePath } from '../../lib/client/geometry';
import { ScrubChart } from './Scrub';

/**
 * Trend sparkline. `trend` is the smoothed series (line); `raw` are individual observations (hollow dots).
 * Gaps (`null`) are skipped, never drawn as zero. Pass `tip` to make it scrubbable: hover, drag or arrow keys
 * move a crosshair and the tooltip follows on a spring.
 */
export function Spark({
  trend,
  raw,
  width = 220,
  height = 56,
  stroke = 'var(--accent)',
  label,
  className,
  tip,
}: {
  trend: readonly (number | null)[];
  raw?: readonly (number | null)[];
  width?: number;
  height?: number;
  stroke?: string;
  label: string;
  className?: string;
  /** Tooltip content for a point index. Omit for a static sparkline. */
  tip?: (index: number) => ReactNode;
}) {
  const n = Math.max(trend.length, raw?.length ?? 0);
  const [lo, hi] = extent([...trend, ...(raw ?? [])], 0.14, 0.4);
  const x = linear([0, Math.max(1, n - 1)], [5, width - 5]);
  const y = linear([lo, hi], [height - 5, 5]);
  const pts = trend.flatMap((v, i) => (v === null ? [] : [{ x: x(i), y: y(v) }]));
  const last = pts[pts.length - 1];
  const empty = pts.length === 0 && !(raw ?? []).some((v) => v !== null);

  const marks = (active: number | null) => {
    const at = active !== null ? (trend[active] ?? raw?.[active] ?? null) : null;
    return (
      <>
        {empty ? <line x1={5} x2={width - 5} y1={height / 2} y2={height / 2} stroke="var(--line-strong)" strokeDasharray="2 5" /> : null}
        {active !== null ? <line x1={x(active)} x2={x(active)} y1={2} y2={height - 2} stroke="var(--ink)" strokeWidth={1} opacity={0.35} vectorEffect="non-scaling-stroke" /> : null}
        {(raw ?? []).map((v, i) => (v === null ? null : <circle key={i} cx={x(i)} cy={y(v)} r={active === i ? 3.2 : 2.1} fill="var(--bg)" stroke="var(--ink-3)" strokeWidth={1} vectorEffect="non-scaling-stroke" />))}
        {pts.length > 1 ? <path d={linePath(pts)} fill="none" stroke={stroke} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" /> : null}
        {active !== null && at !== null ? (
          <circle cx={x(active)} cy={y(at)} r={3.8} fill={stroke} stroke="var(--bg)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        ) : last ? (
          <circle cx={last.x} cy={last.y} r={3.4} fill={stroke} stroke="var(--bg)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        ) : null}
      </>
    );
  };

  if (tip && !empty) {
    return (
      <div className={className ?? 'block w-full'} style={{ height }}>
        <ScrubChart width={width} height={height} xs={Array.from({ length: n }, (_, i) => x(i))} label={label} tip={tip} tipY={-44} stretch className="h-full">
          {marks}
        </ScrubChart>
      </div>
    );
  }
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className={className ?? 'block w-full'} role="img" aria-label={label} preserveAspectRatio="none">
      {marks(null)}
    </svg>
  );
}
