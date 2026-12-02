'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { cx } from '../ui/kit';

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/**
 * Measures an element's CSS width via ResizeObserver so SVG charts can match their viewBox 1:1 to rendered
 * CSS pixels (keeping 11px axis labels crisp and circles geometric across 360px–1440px).
 */
export function useContainerWidth<T extends HTMLElement = HTMLDivElement>(fallback = 640): [RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(fallback);

  useIsoLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 0) setWidth(w);
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect.width ?? el.getBoundingClientRect().width);
      if (w > 0) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return [ref, width];
}

/** Exact Euclidean polyline length for `.arc-draw` stroke-dashoffset reveals. */
export function pathLength(points: readonly { x: number; y: number }[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const dx = points[i]!.x - points[i - 1]!.x;
    const dy = points[i]!.y - points[i - 1]!.y;
    total += Math.hypot(dx, dy);
  }
  return Math.max(1, Math.ceil(total));
}

/**
 * Hover / drag / arrow-key scrubbing for an SVG chart.
 *
 * The chart is drawn in view-box units (`width` × `height`); `xs` holds the x position of every data point.
 * `children(active)` draws the marks (and its own crosshair, if it wants one); `tip(index)` fills the tooltip,
 * which clamps inside the container edges and stays pinned above the plot on touch devices.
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
  /** Tooltip offset from the top of the chart, in px (desktop pointer). */
  tipY?: number;
  /** Stretch to the container instead of preserving the aspect ratio. */
  stretch?: boolean;
}) {
  const [active, setActive] = useState<number | null>(null);
  const [touchMode, setTouchMode] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState(width);
  const [tipW, setTipW] = useState(0);

  useIsoLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const sync = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setBox(w);
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? el.getBoundingClientRect().width;
      if (w > 0) setBox(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useIsoLayoutEffect(() => {
    const el = tipRef.current;
    if (!el || active === null) return;
    const w = el.offsetWidth;
    if (w > 0 && w !== tipW) setTipW(w);
  }, [active, box, tipW]);

  // On touch, keep the last tapped point readable after finger lift until tap-outside or Escape.
  useEffect(() => {
    if (active === null || !touchMode) return;
    const onOutside = (event: Event) => {
      const target = event.target as Node | null;
      if (boxRef.current && target && !boxRef.current.contains(target)) {
        setActive(null);
      }
    };
    const onEsc = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setActive(null);
    };
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('keydown', onEsc);
    };
  }, [active, touchMode]);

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

  const onMove = (e: PointerEvent) => {
    setTouchMode(e.pointerType === 'touch');
    setActive(nearest(e.clientX));
  };
  const onLeave = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return;
    setActive(null);
  };
  const onKey = (e: KeyboardEvent) => {
    if (xs.length === 0) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      setTouchMode(false);
      setBox(boxRef.current?.getBoundingClientRect().width ?? box);
      setActive((a) => Math.max(0, Math.min(xs.length - 1, (a ?? xs.length - 1) + (e.key === 'ArrowRight' ? 1 : -1))));
    } else if (e.key === 'Escape') {
      setActive(null);
    }
  };

  const safeIndex = active !== null && active < xs.length ? active : null;
  const rawX = safeIndex !== null && width > 0 ? ((xs[safeIndex] ?? 0) / width) * box : 0;
  const edgePad = 6;
  const effectiveTipW = tipW > 0 ? tipW : 136;
  const clampedLeft =
    box > 0
      ? Math.max(edgePad, Math.min(Math.max(edgePad, box - effectiveTipW - edgePad), rawX - effectiveTipW / 2))
      : edgePad;

  return (
    <div
      ref={boxRef}
      className={cx('scrub relative select-none outline-none focus-visible:ring-2 focus-visible:ring-accent/50', className)}
      tabIndex={xs.length > 0 ? 0 : -1}
      role="group"
      aria-label={`${label}. Hover, drag or use the arrow keys to read values.`}
      onPointerMove={onMove}
      onPointerDown={onMove}
      onPointerLeave={onLeave}
      onBlur={() => {
        if (!touchMode) setActive(null);
      }}
      onKeyDown={onKey}
    >
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="block h-auto w-full"
        style={stretch ? { height: '100%' } : undefined}
        preserveAspectRatio={stretch ? 'none' : 'xMidYMid meet'}
        role="img"
        aria-label={label}
      >
        {children(safeIndex)}
      </svg>
      {safeIndex !== null ? (
        <div
          ref={tipRef}
          className="chart-tip max-w-[calc(100%-12px)] max-sm:whitespace-normal"
          role="status"
          style={
            touchMode
              ? {
                  top: 'auto',
                  bottom: 'calc(100% + 6px)',
                  transform: `translate3d(${clampedLeft.toFixed(1)}px, 0px, 0)`,
                }
              : {
                  transform: `translate3d(${clampedLeft.toFixed(1)}px, ${tipY}px, 0)`,
                }
          }
        >
          {tip(safeIndex)}
        </div>
      ) : null}
    </div>
  );
}
