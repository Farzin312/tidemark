'use client';

import type { ReactNode } from 'react';
import { arcLength, arcPath } from '../../lib/client/geometry';
import { ThemeToggle, Wordmark } from '../shell/ShellFrame';
import { Num } from '../ui/Num';

/** Only same-origin app paths are accepted as a post-sign-in destination. */
export function safeNext(raw: string | null): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\') || raw.startsWith('/login') || raw.startsWith('/setup')) return '/';
  return raw;
}

export function readQuery(name: string): string | null {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get(name);
}

/** Split editorial frame shared by /login and /setup. */
export function AuthFrame({ children, kicker }: { children: ReactNode; kicker: string }) {
  const len = arcLength(92, 270);
  return (
    <div className="grid min-h-dvh lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
      {/* ── Brand side */}
      <section className="relative hidden overflow-hidden border-r border-line bg-surface lg:flex lg:flex-col lg:justify-between lg:px-14 lg:py-12">
        <Wordmark />
        <div className="relative">
          <p className="eyebrow">{kicker}</p>
          <h1 className="display mt-4 text-[68px] leading-[0.95] text-ink xl:text-[84px]">
            Train on
            <br />
            what&apos;s <span className="display-italic text-accent-ink">true</span>.
          </h1>
          <p className="mt-6 max-w-[42ch] text-[16.5px] leading-relaxed text-ink-2">
            Nutrition, strength, cardio and body trends in one calm place — with a coach that shows its working and numbers that admit what they don&apos;t know.
          </p>

          <div className="mt-10 grid max-w-[520px] grid-cols-[auto_1fr] items-center gap-8">
            <svg viewBox="0 0 220 220" className="h-[168px] w-[168px]" role="img" aria-label="Illustration of the daily energy dial">
              <path d={arcPath(110, 110, 92, 225, 495)} fill="none" stroke="var(--line-strong)" strokeWidth={13} strokeLinecap="round" opacity={0.5} />
              <path className="arc" d={arcPath(110, 110, 92, 225, 495)} fill="none" stroke="var(--accent)" strokeWidth={13} strokeLinecap="round" strokeDasharray={`${len} ${len}`} strokeDashoffset={len * 0.34} />
              <path d={arcPath(110, 110, 72, 225, 495)} fill="none" stroke="var(--line-strong)" strokeWidth={6} strokeLinecap="round" opacity={0.5} />
              <path className="arc" d={arcPath(110, 110, 72, 225, 495)} fill="none" stroke="var(--ink)" strokeWidth={6} strokeLinecap="round" strokeDasharray={`${arcLength(72, 270)} ${arcLength(72, 270)}`} strokeDashoffset={arcLength(72, 270) * 0.22} />
            </svg>
            <dl className="space-y-3.5 text-[13.5px]">
              <Grammar term={<Num value={null} />} text="Unknown stays unknown. Never a quiet zero." />
              <Grammar term={<Num value={1840} partial={{ known: 3, total: 4 }} />} text="Partial sums are lower bounds, and say so." />
              <Grammar term={<Num value={2487} estimated />} text="Estimates wear a tilde, with the math one tap away." />
            </dl>
          </div>
        </div>
        <p className="text-[12px] text-ink-3">Self-hosted · your data lives on this instance · every write leaves a receipt you can undo</p>
      </section>

      {/* ── Form side */}
      <section className="flex min-h-dvh flex-col px-5 py-6 sm:px-10 lg:px-16 lg:py-10">
        <div className="flex items-center justify-between">
          <span className="lg:invisible">
            <Wordmark />
          </span>
          <ThemeToggle />
        </div>
        <div className="mx-auto flex w-full max-w-[440px] flex-1 flex-col justify-center py-10">{children}</div>
      </section>
    </div>
  );
}

function Grammar({ term, text }: { term: ReactNode; text: string }) {
  return (
    <div className="grid grid-cols-[112px_1fr] items-baseline gap-3">
      <dt className="text-[19px] font-medium text-ink">{term}</dt>
      <dd className="leading-snug text-ink-2">{text}</dd>
    </div>
  );
}
