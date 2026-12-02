'use client';

import { TideMascot } from '../components/mascot/TideMascot';
import { useEffect, useState } from 'react';

/** Short, friendly lines that cycle under the title while a route streams in. */
const PHRASES = ['Syncing fuel & lifts…', 'Lacing up…', 'Chalking the bar…', 'Filling the bottle…', 'Checking the tide charts…'];
const SEGMENTS = 8;

export default function Loading() {
  const [at, setAt] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setAt((n) => (n + 1) % PHRASES.length), 1800);
    return () => window.clearInterval(id);
  }, []);

  return (
    <div role="status" aria-label="Loading Tidemark" className="grid min-h-[62dvh] place-items-center px-4 py-12">
      <div className="flex w-full max-w-[280px] flex-col items-center text-center">
        <TideMascot stage="rookie" pose="celebrating" size={132} ariaLabel="" />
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
