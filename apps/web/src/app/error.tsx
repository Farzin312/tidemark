'use client';

import Link from 'next/link';
import { useEffect } from 'react';

/**
 * Route error boundary. Tide holds the map, a tangerine `Hit a snag` badge names the state, and the two ways out
 * are `Try again` (re-render the segment) and `Back to Today`. The server digest, when there is one, is shown so
 * the failure can be found in the logs.
 */
export default function RouteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div role="alert" className="grid min-h-[62dvh] place-items-center px-4 py-12">
      <div className="flex w-full max-w-[460px] flex-col items-center text-center">
        <span className="tide-float inline-block">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/mascot/tide-lost.png" width={168} height={168} alt="" aria-hidden draggable={false} decoding="async" className="tide-art" />
        </span>
        <span className="chip chip-coral mt-4">Hit a snag</span>
        <h1 className="mt-3 text-[24px] font-semibold leading-tight tracking-[-0.03em] text-ink">This screen tripped up</h1>
        <p className="mt-2 max-w-[42ch] text-[14px] leading-snug text-ink-2">
          Something went wrong while loading it. Everything you&apos;ve logged is safe — try again, or head back to Today.
        </p>
        {error.digest ? (
          <p className="mt-3 text-[12px] text-ink-3">
            Error code <span className="num font-medium text-ink-2">{error.digest}</span>
          </p>
        ) : null}
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button type="button" className="btn btn-primary" onClick={() => reset()}>
            Try again
          </button>
          <Link href="/" className="btn">
            Back to Today
          </Link>
        </div>
      </div>
    </div>
  );
}
