import type { ReactNode } from 'react';
import { IconSpark } from '../ui/CadenceIcons';

/** A local instrument in the thread: a hairline-topped section with a quiet `Local · $0` eyebrow. */
export function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="animate-enter min-w-0 border-t border-line pt-4">
      <p className="eyebrow flex items-center gap-1.5">
        <IconSpark size={12} tone="accent" className="shrink-0" />
        Local instrument · $0
      </p>
      <h3 className="mt-1 text-[16px] font-semibold leading-snug tracking-[-0.01em] text-ink">{title}</h3>
      <div className="mt-3">{children}</div>
    </section>
  );
}
