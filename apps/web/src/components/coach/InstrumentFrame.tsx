import type { ReactNode } from 'react';

export function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="animate-enter min-w-0 border-t border-line pt-4">
      <h3 className="text-[16px] font-semibold leading-snug tracking-[-0.01em] text-ink">{title}</h3>
      <div className="mt-3">{children}</div>
    </section>
  );
}
