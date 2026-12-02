'use client';

import type { CSSProperties, ReactNode } from 'react';
import { extent, linear, linePath } from '../../lib/client/geometry';
import { cx } from '../ui/kit';
import { pathLength, ScrubChart, useContainerWidth } from './Scrub';

/**
 * Trend sparkline. `trend` is the smoothed series (solid line + flat translucent area wash, zero gradients);
 * `raw` are individual observations drawn as crisp hollow geometric diamonds. Measures its own width via
 * ResizeObserver so marks stay sharp and undistorted from 390px phones to 1920px desktop.
 */
export function Spark({
  trend,
  raw,
  width = 260,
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
  const [wrapRef, measuredW] = useContainerWidth<HTMLDivElement>(width);
  const w = Math.max(120, measuredW);
  const n = Math.max(trend.length, raw?.length ?? 0);
  const [lo, hi] = extent([...trend, ...(raw ?? [])], 0.14, 0.4);
  const x = linear([0, Math.max(1, n - 1)], [8, w - 8]);
  const y = linear([lo, hi], [height - 7, 7]);
  const pts = trend.flatMap((v, i) => (v === null ? [] : [{ x: x(i), y: y(v) }]));
  const last = pts[pts.length - 1];
  const empty = pts.length === 0 && !(raw ?? []).some((v) => v !== null);
  const line = pts.length > 1 ? linePath(pts) : '';
  const area =
    pts.length > 1
      ? `${line} L ${pts[pts.length - 1]!.x.toFixed(2)} ${(height - 4).toFixed(2)} L ${pts[0]!.x.toFixed(2)} ${(height - 4).toFixed(2)} Z`
      : '';
  const len = pts.length > 1 ? pathLength(pts) : 1;

  const marks = (active: number | null) => {
    const at = active !== null ? (trend[active] ?? raw?.[active] ?? null) : null;
    return (
      <>
        {empty ? (
          <line x1={8} x2={w - 8} y1={height / 2} y2={height / 2} stroke="var(--line-strong)" strokeDasharray="3 5" />
        ) : null}
        {area ? <path d={area} fill={stroke} fillOpacity={0.1} /> : null}
        {active !== null ? (
          <line x1={x(active)} x2={x(active)} y1={2} y2={height - 2} stroke="var(--ink)" strokeWidth={1} strokeDasharray="2 3" opacity={0.32} />
        ) : null}
        {(raw ?? []).map((v, i) => {
          if (v === null) return null;
          const cxPos = x(i);
          const cyPos = y(v);
          const hot = active === i;
          const half = hot ? 2.8 : 2.1;
          return (
            <rect
              key={i}
              x={cxPos - half}
              y={cyPos - half}
              width={half * 2}
              height={half * 2}
              rx={0.6}
              transform={`rotate(45 ${cxPos.toFixed(2)} ${cyPos.toFixed(2)})`}
              fill={hot ? 'var(--ink)' : 'var(--elevated)'}
              stroke={hot ? 'var(--ink)' : 'var(--ink-3)'}
              strokeWidth={1.15}
            />
          );
        })}
        {line ? (
          <path
            className="arc-draw"
            d={line}
            fill="none"
            stroke={stroke}
            strokeWidth={2.2}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray={`${len} ${len}`}
            strokeDashoffset={0}
            style={{ ['--len' as string]: len } as CSSProperties}
          />
        ) : null}
        {active !== null && at !== null ? (
          <g>
            <rect x={x(active) - 7} y={y(at) - 7} width={14} height={14} rx={3} fill={stroke} fillOpacity={0.18} />
            <rect x={x(active) - 3.6} y={y(at) - 3.6} width={7.2} height={7.2} rx={1.5} fill={stroke} stroke="var(--bg)" strokeWidth={1.6} />
          </g>
        ) : last ? (
          <g>
            <rect x={last.x - 6} y={last.y - 6} width={12} height={12} rx={2.5} fill={stroke} fillOpacity={0.16} />
            <rect x={last.x - 3.2} y={last.y - 3.2} width={6.4} height={6.4} rx={1.4} fill={stroke} stroke="var(--bg)" strokeWidth={1.5} />
          </g>
        ) : null}
      </>
    );
  };

  if (tip && !empty) {
    return (
      <div ref={wrapRef} className={cx('block w-full', className)} style={{ height }}>
        <ScrubChart width={w} height={height} xs={Array.from({ length: n }, (_, i) => x(i))} label={label} tip={tip} tipY={-48} className="h-full">
          {marks}
        </ScrubChart>
      </div>
    );
  }
  return (
    <div ref={wrapRef} className={cx('block w-full', className)} style={{ height }}>
      <svg viewBox={`0 0 ${w} ${height}`} className="block h-full w-full" role="img" aria-label={label} preserveAspectRatio="xMidYMid meet">
        {marks(null)}
      </svg>
    </div>
  );
}
