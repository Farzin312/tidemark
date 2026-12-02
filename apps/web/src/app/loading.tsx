'use client';

import { useEffect, useState } from 'react';

/** Short, friendly lines that cycle under the title while a route streams in. */
const PHRASES = ['Syncing fuel & lifts…', 'Lacing up…', 'Chalking the bar…', 'Filling the bottle…', 'Checking the tide charts…'];
const SEGMENTS = 8;

/**
 * The route-gap loader: Tide (the Fox/Shiba) hops in place above a flat, segmented Electric Cobalt / Tangerine /
 * gold loader bar. Flat fills only, no glow. Under `prefers-reduced-motion: reduce` Tide stands still and the bar
 * holds every block solid (see `.tide-hop` and `.tide-wave-track` in `globals.css`).
 */
export default function Loading() {
  const [at, setAt] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setAt((n) => (n + 1) % PHRASES.length), 1800);
    return () => window.clearInterval(id);
  }, []);

  return (
    <div role="status" aria-label="Loading Tidemark" className="grid min-h-[62dvh] place-items-center px-4 py-12">
      <div className="flex w-full max-w-[280px] flex-col items-center text-center">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/mascot/tide-idle.png" width={132} height={132} alt="" aria-hidden draggable={false} decoding="async" className="tide-art tide-hop" />
        <span aria-hidden className="mt-1 block h-[5px] w-16 rounded-[3px] bg-sunken" />
        <p className="mt-5 text-[17px] font-semibold leading-tight tracking-[-0.025em] text-ink">Warming up Tidemark</p>
        <p key={at} aria-hidden className="tide-phrase mt-1.5 h-[18px] text-[13px] leading-[18px] text-ink-3">
          {PHRASES[at]}
        </p>
        <div aria-hidden className="tide-wave-track mt-5">
          {Array.from({ length: SEGMENTS }, (_, i) => (
            <span key={i} className="tide-wave-bar" />
          ))}
        </div>
      </div>
    </div>
  );
}
