'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { fmt } from '../../lib/client/format';

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export interface AnimatedNumberProps {
  value: number;
  decimals?: number;
  /** Roll duration in ms. */
  duration?: number;
  /** Roll up from zero the first time it appears. Later changes always ease from the previous value. */
  rollOnMount?: boolean;
  /** Custom formatter for the displayed (intermediate) value. Defaults to `fmt(value, decimals)`. */
  format?: (value: number) => string;
  className?: string;
}

/**
 * A tabular-numeral roll-up driven by requestAnimationFrame. It renders exactly one text node, so reading the
 * DOM (`textContent`, copy, the accessibility tree) never yields the value twice. While the number is still
 * rolling, the element is exposed as a single labelled graphic carrying the final value, so a screen reader
 * hears `2,450` rather than whichever frame it lands on. Renders the final value immediately on the server and
 * under `prefers-reduced-motion`.
 */
export function AnimatedNumber({ value, decimals = 0, duration = 720, rollOnMount = true, format, className }: AnimatedNumberProps) {
  const [shown, setShown] = useState(value);
  const shownRef = useRef(value);
  const mounted = useRef(false);

  useIsoLayoutEffect(() => {
    const from = mounted.current ? shownRef.current : rollOnMount ? 0 : value;
    mounted.current = true;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    if (reduce || duration <= 0 || from === value || !Number.isFinite(value) || !Number.isFinite(from)) {
      shownRef.current = value;
      setShown(value);
      return;
    }
    const start = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const next = t === 1 ? value : from + (value - from) * (1 - Math.pow(1 - t, 4));
      shownRef.current = next;
      setShown(next);
      if (t < 1) raf = requestAnimationFrame(step);
    };
    shownRef.current = from;
    setShown(from);
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, duration, rollOnMount]);

  const text = (n: number) => (format ? format(n) : fmt(n, decimals));
  const final = text(value);
  const current = text(shown);
  const rolling = current !== final;
  return (
    <span className={`num${className ? ` ${className}` : ''}`} aria-live="off" role={rolling ? 'img' : undefined} aria-label={rolling ? final : undefined}>
      {current}
    </span>
  );
}
