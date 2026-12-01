import type { ReactNode } from 'react';

/**
 * Editorial section shared by every Coach instrument: one hairline above, no box, no fill — it reads as part
 * of the thread. Instruments are plain arithmetic over the user's own records, computed on the device; a
 * whisper-quiet `Local` says so once instead of a footer on every instrument.
 */
export function Frame({ title, kicker, children, local = true }: { title: string; kicker: string; children: ReactNode; local?: boolean }) {
  return (
    <section className="animate-enter min-w-0 border-t border-line pt-4">
      <div className="flex items-baseline justify-between gap-3">
        <p className="eyebrow truncate">{kicker}</p>
        {local ? (
          <span className="shrink-0 text-[10.5px] font-medium text-ink-3/70" data-tip="Computed on this device" data-tip-align="right">
            Local
          </span>
        ) : null}
      </div>
      <h3 className="mt-1 text-[16px] font-semibold leading-snug tracking-[-0.01em] text-ink">{title}</h3>
      <div className="mt-3">{children}</div>
    </section>
  );
}
