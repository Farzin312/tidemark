import type { ReactNode } from 'react';

/** Card chrome shared by every deterministic Coach instrument. */
export function Frame({ title, kicker, children }: { title: string; kicker: string; children: ReactNode }) {
  return (
    <div className="rise rounded-[18px] border border-line bg-bg px-4 py-3.5">
      <p className="eyebrow">{kicker}</p>
      <p className="display mt-1 text-[21px] text-ink">{title}</p>
      <div className="mt-3">{children}</div>
    </div>
  );
}

export function Deterministic() {
  return <p className="mt-3 text-[11.5px] text-ink-3">Computed on this device from your records. No model call, no cost.</p>;
}
