'use client';

import { useId, type CSSProperties, type ReactNode } from 'react';
import { extent, linear, linePath } from '../../lib/client/geometry';
import { cx } from '../ui/kit';
import { pathLength, ScrubChart, useContainerWidth } from './Scrub';

/**
 * Trend sparkline. `trend` is the smoothed series (line + soft gradient wash); `raw` are individual
 * observations (hollow geometric circles). Measures its own width via ResizeObserver so circles never
 * distort into ovals at wide desktop widths.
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
  const gradId = useId();
  const [wrapRef, measuredW] = useContainerWidth<HTMLDivElement>(width);
  const w = Math.max(120, measuredW);
  const n = Math.max(trend.length, raw?.length ?? 0);
  const [lo, hi] = extent([...trend, ...(raw ?? [])], 0.14, 0.4);
  const x = linear([0, Math.max(1, n - 1)], [6, w - 6]);
  const y = linear([lo, hi], [height - 6, 6]);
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
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={stroke} stopOpacity="0.18" />
            <stop offset="100%" stopColor={stroke} stopOpacity="0" />
          </linearGradient>
        </defs>
        {empty ? <line x1={6} x2={w - 6} y1={height / 2} y2={height / 2} stroke="var(--line-strong)" strokeDasharray="2 5" /> : null}
        {area ? <path d={area} fill={`url(#${gradId})`} /> : null}
        {active !== null ? <line x1={x(active)} x2={x(active)} y1={2} y2={height - 2} stroke="var(--ink)" strokeWidth={1} opacity={0.28} /> : null}
        {(raw ?? []).map((v, i) =>
          v === null ? null : (
            <circle
              key={i}
              cx={x(i)}
              cy={y(v)}
              r={active === i ? 3.2 : 2.1}
              fill="var(--elevated)"
              stroke={active === i ? 'var(--ink)' : 'var(--ink-3)'}
              strokeWidth={1.1}
            />
          ),
        )}
        {line ? (
          <path
            className="arc-draw"
            d={line}
            fill="none"
            stroke={stroke}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray={`${len} ${len}`}
            strokeDashoffset={0}
            style={{ ['--len' as string]: len } as CSSProperties}
          />
        ) : null}
        {active !== null && at !== null ? (
          <g>
            <circle cx={x(active)} cy={y(at)} r={8.5} fill={stroke} opacity={0.2} />
            <circle cx={x(active)} cy={y(at)} r={3.8} fill={stroke} stroke="var(--bg)" strokeWidth={1.6} />
          </g>
        ) : last ? (
          <g>
            <circle cx={last.x} cy={last.y} r={6.5} fill={stroke} opacity={0.16} />
            <circle cx={last.x} cy={last.y} r={3.3} fill={stroke} stroke="var(--bg)" strokeWidth={1.5} />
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
