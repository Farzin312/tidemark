import type { ReactNode } from 'react';

/**
 * Card chrome shared by every Coach instrument. Instruments are plain arithmetic over the user's own
 * records, computed on the device — the small `Local` chip says so once, instead of a footer on every card.
 */
export function Frame({ title, kicker, children, local = true }: { title: string; kicker: string; children: ReactNode; local?: boolean }) {
  return (
    <div className="animate-enter rounded-2xl border border-line bg-bg px-4 py-3.5">
      <div className="flex items-center justify-between gap-3">
        <p className="eyebrow truncate">{kicker}</p>
        {local ? (
          <span className="chip !h-[18px] !px-1.5 !text-[10px]" data-tip="Computed on this device" data-tip-align="right">
            Local
          </span>
        ) : null}
      </div>
      <p className="mt-1 text-[16px] font-semibold leading-snug tracking-[-0.01em] text-ink">{title}</p>
      <div className="mt-3">{children}</div>
    </div>
  );
}
